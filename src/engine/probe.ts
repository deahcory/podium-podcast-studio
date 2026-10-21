import fs from 'fs';
import path from 'path';
import { AudioProbeResult, LoudnormMeasurements } from './types';
import { runBinary } from './subprocess';

export function parseLoudnormJson(stderr: string): LoudnormMeasurements {
  const matches = stderr.match(/\{\s*"input_i"[\s\S]*?\}/g);
  if (!matches || matches.length === 0) {
    throw new Error('Failed to parse loudnorm JSON measurement from FFmpeg output.');
  }
  return JSON.parse(matches[matches.length - 1]) as LoudnormMeasurements;
}

export async function probeAudioFile(
  ffprobePath: string,
  ffmpegPath: string,
  filePath: string
): Promise<AudioProbeResult> {
  const fileName = path.basename(filePath);
  const baseResult: AudioProbeResult = {
    filePath,
    fileName,
    exists: false,
    valid: false,
    duration: 0,
    channels: 0,
    sampleRate: 0,
    codecName: 'unknown',
    fileSize: 0,
    integratedLufs: -99,
    truePeakDbtp: -99,
    lra: 0,
    isSilent: false,
    isHotPeak: false,
  };

  if (!filePath || !fs.existsSync(filePath)) {
    return {
      ...baseResult,
      exists: false,
      valid: false,
      error: `file not found: ${fileName || filePath}`,
    };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      return {
        ...baseResult,
        exists: true,
        valid: false,
        error: `Rejected "${fileName}": File is empty (0 bytes).`,
      };
    }
  } catch (err: any) {
    return {
      ...baseResult,
      exists: false,
      valid: false,
      error: `Rejected "${fileName}": Unreadable file (${err?.message || 'access error'}).`,
    };
  }

  // 1. Run ffprobe for stream and container metadata
  let probeStdout = '';
  try {
    const res = await runBinary(ffprobePath, [
      '-v',
      'error',
      '-show_format',
      '-show_streams',
      '-of',
      'json',
      filePath,
    ]);
    if (res.exitCode !== 0) {
      return {
        ...baseResult,
        exists: true,
        fileSize: stat.size,
        valid: false,
        error: `Rejected "${fileName}": Unreadable container or decode error.`,
      };
    }
    probeStdout = res.stdout;
  } catch (err: any) {
    return {
      ...baseResult,
      exists: true,
      fileSize: stat.size,
      valid: false,
      error: `Rejected "${fileName}": Probe failed (${err?.message || 'unknown error'}).`,
    };
  }

  let parsed: any;
  try {
    parsed = JSON.parse(probeStdout);
  } catch {
    return {
      ...baseResult,
      exists: true,
      fileSize: stat.size,
      valid: false,
      error: `Rejected "${fileName}": Invalid probe response.`,
    };
  }

  const streams: any[] = Array.isArray(parsed.streams) ? parsed.streams : [];
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  if (!audioStream) {
    return {
      ...baseResult,
      exists: true,
      fileSize: stat.size,
      valid: false,
      error: `Rejected "${fileName}": No audio stream found.`,
    };
  }

  const duration = Number(audioStream.duration ?? parsed.format?.duration ?? 0);
  if (!Number.isFinite(duration) || duration <= 0) {
    return {
      ...baseResult,
      exists: true,
      fileSize: stat.size,
      valid: false,
      error: `Rejected "${fileName}": Zero or invalid duration.`,
    };
  }

  const channels = Number(audioStream.channels ?? 0);
  const sampleRate = Number(audioStream.sample_rate ?? 0);
  const codecName = String(audioStream.codec_name ?? 'unknown');
  const bitRate = Number(audioStream.bit_rate ?? parsed.format?.bit_rate ?? 0) || undefined;

  if (channels <= 0 || sampleRate <= 0) {
    return {
      ...baseResult,
      exists: true,
      fileSize: stat.size,
      valid: false,
      error: `Rejected "${fileName}": Invalid channel count or sample rate.`,
    };
  }

  // 2. Decode & Loudness pre-check with ffmpeg loudnorm pass 1 (sample first 15s for instant import; full timeline is measured during build)
  try {
    const decodeRes = await runBinary(ffmpegPath, [
      '-hide_banner',
      '-nostats',
      '-t',
      '15',
      '-i',
      filePath,
      '-vn',
      '-af',
      'loudnorm=I=-16:TP=-1.0:LRA=11:print_format=json',
      '-f',
      'null',
      '-',
    ]);

    if (decodeRes.exitCode !== 0) {
      return {
        ...baseResult,
        exists: true,
        fileSize: stat.size,
        duration,
        channels,
        sampleRate,
        codecName,
        bitRate,
        valid: false,
        error: `Rejected "${fileName}": Audio decode error during verification.`,
      };
    }

    const ln = parseLoudnormJson(decodeRes.stderr);
    const rawI = parseFloat(ln.input_i);
    const rawTp = parseFloat(ln.input_tp);
    const rawLra = parseFloat(ln.input_lra);

    const integratedLufs = Number.isFinite(rawI) ? rawI : -99.0;
    const truePeakDbtp = Number.isFinite(rawTp) ? rawTp : -99.0;
    const lra = Number.isFinite(rawLra) ? rawLra : 0;

    const isSilent = !Number.isFinite(rawI) || rawI <= -70.0;
    const isHotPeak = Number.isFinite(rawTp) && rawTp >= -0.05;

    return {
      filePath,
      fileName,
      exists: true,
      valid: true,
      duration,
      channels,
      sampleRate,
      codecName,
      bitRate,
      fileSize: stat.size,
      integratedLufs,
      truePeakDbtp,
      lra,
      isSilent,
      isHotPeak,
    };
  } catch (err: any) {
    return {
      ...baseResult,
      exists: true,
      fileSize: stat.size,
      duration,
      channels,
      sampleRate,
      codecName,
      bitRate,
      valid: false,
      error: `Rejected "${fileName}": Decode check failed (${err?.message || 'corrupt audio'}).`,
    };
  }
}

export async function probeCoverImage(
  ffprobePath: string,
  imagePath: string
): Promise<{ valid: boolean; codecName?: string; error?: string }> {
  const fileName = path.basename(imagePath);
  if (!imagePath || !fs.existsSync(imagePath)) {
    return { valid: false, error: `Cover image not found: ${fileName}` };
  }
  try {
    const stat = fs.statSync(imagePath);
    if (!stat.isFile() || stat.size === 0) {
      return { valid: false, error: `Cover image "${fileName}" is empty.` };
    }
    const res = await runBinary(ffprobePath, [
      '-v',
      'error',
      '-show_streams',
      '-of',
      'json',
      imagePath,
    ]);
    if (res.exitCode !== 0) {
      return { valid: false, error: `Cover image "${fileName}" cannot be read as JPG/PNG.` };
    }
    const data = JSON.parse(res.stdout);
    const streams: any[] = Array.isArray(data.streams) ? data.streams : [];
    const videoStream = streams.find(
      (s) => s.codec_type === 'video' && (s.codec_name === 'mjpeg' || s.codec_name === 'png')
    );
    if (!videoStream || Number(videoStream.width ?? 0) <= 0 || Number(videoStream.height ?? 0) <= 0) {
      return { valid: false, error: `Cover image "${fileName}" is not a valid JPG or PNG image.` };
    }
    return { valid: true, codecName: videoStream.codec_name };
  } catch {
    return { valid: false, error: `Cover image "${fileName}" is corrupt or unreadable.` };
  }
}
