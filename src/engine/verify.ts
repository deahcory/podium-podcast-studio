import fs from 'fs';
import path from 'path';
import {
  DeliverableOutput,
  EncodingSettings,
  EpisodeMetadata,
  StageContext,
} from './types';
import { runBinary } from './subprocess';
import { parseLoudnormJson } from './probe';

export async function runVerifyStage(
  ctx: StageContext,
  outputMp3Path: string,
  encoding: EncodingSettings,
  metadata: EpisodeMetadata,
  expectedCoverArtEmbedded: boolean,
  expectedDurationSeconds: number,
  expectedChaptersCount = 0
): Promise<DeliverableOutput> {
  if (!fs.existsSync(outputMp3Path)) {
    throw new Error(`file not found: ${path.basename(outputMp3Path)}`);
  }

  ctx.onProgress('verify', 0, 'Verifying output MP3 container, stream specs, chapters, and ID3 tags...');

  const stat = fs.statSync(outputMp3Path);
  const failures: string[] = [];

  // 1. Re-probe the MP3 with ffprobe (including chapters)
  const probeRes = await runBinary(
    ctx.ffprobePath,
    [
      '-v',
      'error',
      '-show_format',
      '-show_streams',
      '-show_chapters',
      '-of',
      'json',
      outputMp3Path,
    ],
    { onLog: ctx.onLog, signal: ctx.signal }
  );

  if (probeRes.exitCode !== 0) {
    throw new Error(`Verification ffprobe failed on output MP3 (exit code ${probeRes.exitCode}).`);
  }

  const parsed = JSON.parse(probeRes.stdout);
  const streams: any[] = Array.isArray(parsed.streams) ? parsed.streams : [];
  const chaptersArr: any[] = Array.isArray(parsed.chapters) ? parsed.chapters : [];
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const videoStream = streams.find((s) => s.codec_type === 'video');

  if (!audioStream) {
    failures.push('No audio stream found in output MP3.');
  }

  const codecName = String(audioStream?.codec_name ?? 'unknown');
  const sampleRate = Number(audioStream?.sample_rate ?? 0);
  const channels = Number(audioStream?.channels ?? 0);
  const streamBitRateBps = Number(audioStream?.bit_rate ?? parsed.format?.bit_rate ?? 0);
  const bitRateKbps = Math.round(streamBitRateBps / 1000);
  const duration = Number(audioStream?.duration ?? parsed.format?.duration ?? 0);

  if (codecName !== 'mp3') {
    failures.push(`Codec mismatch: expected "mp3", got "${codecName}".`);
  }
  if (sampleRate !== 44100) {
    failures.push(`Sample rate mismatch: expected 44100 Hz, got ${sampleRate} Hz.`);
  }
  if (channels !== encoding.channels) {
    failures.push(
      `Channel count mismatch: expected ${encoding.channels} (${encoding.channels === 1 ? 'Mono' : 'Stereo'}), got ${channels}.`
    );
  }
  if (Math.abs(bitRateKbps - encoding.bitrateKbps) > 4) {
    failures.push(
      `Bit rate mismatch: expected ${encoding.bitrateKbps} kbps CBR, got ${bitRateKbps} kbps.`
    );
  }

  // 2. Verify ID3 tags, chapters, and cover art
  const rawTags: Record<string, any> = parsed.format?.tags ?? {};
  const id3Tags: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawTags)) {
    id3Tags[k.toLowerCase()] = String(v);
  }

  if (!id3Tags.title || id3Tags.title !== metadata.title.trim()) {
    failures.push(
      `ID3 Title tag mismatch: expected "${metadata.title.trim()}", got "${id3Tags.title ?? '(missing)'}".`
    );
  }
  if (!id3Tags.artist || id3Tags.artist !== metadata.artist.trim()) {
    failures.push(
      `ID3 Artist tag mismatch: expected "${metadata.artist.trim()}", got "${id3Tags.artist ?? '(missing)'}".`
    );
  }
  if (!id3Tags.album || id3Tags.album !== metadata.album.trim()) {
    failures.push(
      `ID3 Album tag mismatch: expected "${metadata.album.trim()}", got "${id3Tags.album ?? '(missing)'}".`
    );
  }

  const coverArtEmbedded = Boolean(videoStream);
  if (expectedCoverArtEmbedded && !coverArtEmbedded) {
    failures.push('Cover art was supplied and valid, but no attached picture stream was found in output MP3.');
  }

  const chaptersEmbeddedCount = chaptersArr.length;
  if (expectedChaptersCount > 0 && chaptersEmbeddedCount !== expectedChaptersCount) {
    failures.push(
      `ID3 Chapters mismatch: expected ${expectedChaptersCount} embedded chapters, found ${chaptersEmbeddedCount}.`
    );
  }

  // 3. Re-run loudnorm Pass 1 measurement against the final MP3
  ctx.onProgress('verify', 30, 'Verifying post-encode integrated loudness and true peak...');

  const lnRes = await runBinary(
    ctx.ffmpegPath,
    [
      '-hide_banner',
      '-i',
      outputMp3Path,
      '-vn',
      '-af',
      'loudnorm=I=-16:TP=-1.0:LRA=11:print_format=json',
      '-f',
      'null',
      '-',
    ],
    {
      onLog: ctx.onLog,
      signal: ctx.signal,
      onProgressSeconds: (sec) => {
        if (expectedDurationSeconds > 0) {
          const pct = Math.min(99, 30 + Math.round((sec / expectedDurationSeconds) * 69));
          ctx.onProgress(
            'verify',
            pct,
            `Verifying MP3 loudness (${sec.toFixed(1)}s / ${expectedDurationSeconds.toFixed(1)}s)...`
          );
        }
      },
    }
  );

  if (lnRes.exitCode !== 0) {
    throw new Error(`Verification loudnorm pass failed (exit code ${lnRes.exitCode}).`);
  }

  const ln = parseLoudnormJson(lnRes.stderr);
  const integratedLufs = parseFloat(ln.input_i);
  const truePeakDbtp = parseFloat(ln.input_tp);

  if (!Number.isFinite(integratedLufs) || Math.abs(integratedLufs - -16.0) > 0.5) {
    failures.push(
      `Integrated loudness out of spec: target -16.0 LUFS (±0.5 LU), measured ${integratedLufs.toFixed(2)} LUFS.`
    );
  }

  if (!Number.isFinite(truePeakDbtp) || truePeakDbtp > -0.9) {
    failures.push(
      `True peak exceeded ceiling: target <= -1.0 dBTP (0.1 dB tolerance), measured ${truePeakDbtp.toFixed(2)} dBTP.`
    );
  }

  ctx.onProgress('verify', 100, failures.length === 0 ? 'Verification passed.' : 'Verification completed with failures.');

  return {
    kind: 'mp3',
    filePath: outputMp3Path,
    fileSize: stat.size,
    duration,
    integratedLufs,
    truePeakDbtp,
    bitRateKbps,
    channels,
    sampleRate,
    codecName,
    coverArtEmbedded,
    chaptersEmbeddedCount,
    id3Tags,
    verified: failures.length === 0,
    verificationFailures: failures,
  };
}
