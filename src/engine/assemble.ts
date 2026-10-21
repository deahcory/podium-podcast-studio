import path from 'path';
import fs from 'fs';
import {
  AssembleStageResult,
  EncodingSettings,
  SilenceTrimSettings,
  StageContext,
  TimelineSegment,
} from './types';
import { runBinary } from './subprocess';
import { calculateTimelineDuration, getSegmentEffectiveDuration } from './timeline';

export function buildAssemblyFilterGraph(
  segments: TimelineSegment[],
  channels: 1 | 2,
  crossfadeMs = 30,
  silenceTrim?: SilenceTrimSettings
): {
  filterComplex: string;
  usedPlainConcatFallback: boolean;
  warnings: string[];
} {
  const crossfadeSec = +(crossfadeMs / 1000).toFixed(4);
  const channelLayout = channels === 1 ? 'mono' : 'stereo';
  const filterParts: string[] = [];
  const warnings: string[] = [];
  let usedPlainConcatFallback = false;

  const thresholdDb = silenceTrim?.thresholdDb ?? -42;
  const minSilenceSec = silenceTrim?.minSilenceDurationSec ?? 0.75;
  const keepSilenceSec = silenceTrim?.keepSilenceSec ?? 0.25;
  const silenceFilterStr =
    silenceTrim && silenceTrim.enabled
      ? `silenceremove=start_periods=1:start_duration=0.02:start_threshold=${thresholdDb}dB:stop_periods=-1:stop_duration=${minSilenceSec}:stop_threshold=${thresholdDb}dB:stop_silence=${keepSilenceSec}`
      : '';

  segments.forEach((seg, idx) => {
    const chain: string[] = [];

    // 1. Optional non-destructive Content Splitter bounds (atrim)
    const fullDur = seg.probe?.duration ?? 0;
    const hasStart = seg.trimStart !== undefined && seg.trimStart > 0.001;
    const hasEnd = seg.trimEnd !== undefined && fullDur > 0 && seg.trimEnd < fullDur - 0.001;
    if (hasStart || hasEnd) {
      const startVal = (seg.trimStart ?? 0).toFixed(3);
      const endVal = (seg.trimEnd ?? fullDur).toFixed(3);
      chain.push(`atrim=start=${startVal}:end=${endVal}`, 'asetpts=PTS-STARTPTS');
    }

    // 2. Optional Silence Trimming on content segments
    if (silenceFilterStr && seg.type === 'content') {
      chain.push(silenceFilterStr);
    }

    // 3. Resample to 44.1 kHz and conform channels
    chain.push(
      'aresample=44100',
      `aformat=sample_fmts=fltp:channel_layouts=${channelLayout}`
    );

    filterParts.push(`[${idx}:a]${chain.join(',')}[a${idx}]`);
  });

  if (segments.length === 1) {
    filterParts.push(`[a0]anull[out]`);
    return {
      filterComplex: filterParts.join('; '),
      usedPlainConcatFallback,
      warnings,
    };
  }

  let currentLabel = 'a0';
  let currentEffectiveDur = getSegmentEffectiveDuration(segments[0]);

  for (let i = 1; i < segments.length; i++) {
    const nextLabel = `a${i}`;
    const outLabel = i === segments.length - 1 ? 'out' : `x${i}`;
    const nextDur = getSegmentEffectiveDuration(segments[i]);

    if (currentEffectiveDur < crossfadeSec * 2 || nextDur < crossfadeSec * 2) {
      usedPlainConcatFallback = true;
      const shortName = path.basename(segments[i].filePath);
      warnings.push(
        `Join #${i} ("${shortName}") used plain concat fallback because a segment was shorter than ${crossfadeMs * 2} ms.`
      );
      filterParts.push(`[${currentLabel}][${nextLabel}]concat=n=2:v=0:a=1[${outLabel}]`);
      currentEffectiveDur += nextDur;
    } else {
      filterParts.push(
        `[${currentLabel}][${nextLabel}]acrossfade=d=${crossfadeSec}:c1=tri:c2=tri[${outLabel}]`
      );
      currentEffectiveDur = currentEffectiveDur + nextDur - crossfadeSec;
    }
    currentLabel = outLabel;
  }

  return {
    filterComplex: filterParts.join('; '),
    usedPlainConcatFallback,
    warnings,
  };
}

export async function runAssembleStage(
  ctx: StageContext,
  segments: TimelineSegment[],
  encoding: EncodingSettings,
  crossfadeMs = 30,
  silenceTrim?: SilenceTrimSettings
): Promise<AssembleStageResult> {
  for (const seg of segments) {
    if (!seg.filePath || !fs.existsSync(seg.filePath)) {
      const name = path.basename(seg.filePath || 'unknown');
      throw new Error(`file not found: ${name}`);
    }
  }

  const preSilenceTrimDurationSeconds = calculateTimelineDuration(segments, crossfadeMs);
  const assembledWavPath = path.join(ctx.tempDir, 'assembled.wav');

  const { filterComplex, usedPlainConcatFallback, warnings } = buildAssemblyFilterGraph(
    segments,
    encoding.channels,
    crossfadeMs,
    silenceTrim
  );

  const inputArgs: string[] = [];
  for (const seg of segments) {
    inputArgs.push('-i', seg.filePath);
  }

  const args: string[] = [
    '-y',
    '-hide_banner',
    ...inputArgs,
    '-filter_complex',
    filterComplex,
    '-map',
    '[out]',
    '-ar',
    '44100',
    assembledWavPath,
  ];

  ctx.onProgress(
    'assemble',
    0,
    silenceTrim?.enabled
      ? 'Assembling timeline, splitting midrolls, trimming silence, and applying crossfades...'
      : 'Assembling segments and applying crossfades...'
  );

  const res = await runBinary(ctx.ffmpegPath, args, {
    onLog: ctx.onLog,
    signal: ctx.signal,
    onProgressSeconds: (sec) => {
      if (preSilenceTrimDurationSeconds > 0) {
        const pct = Math.min(99, Math.round((sec / preSilenceTrimDurationSeconds) * 100));
        ctx.onProgress(
          'assemble',
          pct,
          `Assembling timeline (${sec.toFixed(1)}s / ${preSilenceTrimDurationSeconds.toFixed(1)}s)...`
        );
      }
    },
  });

  if (res.exitCode !== 0 || !fs.existsSync(assembledWavPath)) {
    throw new Error(`Assembly stage failed (exit code ${res.exitCode}). Check the FFmpeg log for details.`);
  }

  // Probe assembled.wav to get exact duration after silence removal & crossfades
  let actualDurationSeconds = preSilenceTrimDurationSeconds;
  try {
    const probeRes = await runBinary(
      ctx.ffprobePath,
      ['-v', 'error', '-show_format', '-of', 'json', assembledWavPath],
      { signal: ctx.signal }
    );
    if (probeRes.exitCode === 0) {
      const parsed = JSON.parse(probeRes.stdout);
      const d = Number(parsed.format?.duration ?? 0);
      if (Number.isFinite(d) && d > 0) {
        actualDurationSeconds = d;
      }
    }
  } catch {
    // Keep preSilenceTrimDurationSeconds fallback
  }

  const trimmedSilenceSeconds = Math.max(0, preSilenceTrimDurationSeconds - actualDurationSeconds);

  ctx.onProgress('assemble', 100, 'Timeline assembly complete.');

  return {
    assembledWavPath,
    durationSeconds: actualDurationSeconds,
    preSilenceTrimDurationSeconds,
    trimmedSilenceSeconds,
    usedPlainConcatFallback,
    warnings,
  };
}
