import path from 'path';
import fs from 'fs';
import { LoudnormStageResult, StageContext } from './types';
import { runBinary } from './subprocess';
import { parseLoudnormJson } from './probe';

export async function runLoudnormStage(
  ctx: StageContext,
  assembledWavPath: string,
  expectedDurationSeconds: number
): Promise<LoudnormStageResult> {
  if (!fs.existsSync(assembledWavPath)) {
    throw new Error(`file not found: ${path.basename(assembledWavPath)}`);
  }

  const notes: string[] = [];

  // Pass 1 — measure (§6)
  ctx.onProgress('loudnorm_pass1', 0, 'Loudnorm Pass 1: Measuring integrated loudness & true peak...');

  const pass1Args = [
    '-hide_banner',
    '-i',
    assembledWavPath,
    '-vn',
    '-af',
    'loudnorm=I=-16:TP=-1.0:LRA=11:print_format=json',
    '-f',
    'null',
    '-',
  ];

  const pass1Res = await runBinary(ctx.ffmpegPath, pass1Args, {
    onLog: ctx.onLog,
    signal: ctx.signal,
    onProgressSeconds: (sec) => {
      if (expectedDurationSeconds > 0) {
        const pct = Math.min(99, Math.round((sec / expectedDurationSeconds) * 100));
        ctx.onProgress(
          'loudnorm_pass1',
          pct,
          `Measuring loudness (${sec.toFixed(1)}s / ${expectedDurationSeconds.toFixed(1)}s)...`
        );
      }
    },
  });

  if (pass1Res.exitCode !== 0) {
    throw new Error(`Loudnorm Pass 1 measurement failed (exit code ${pass1Res.exitCode}).`);
  }

  const pass1Measurements = parseLoudnormJson(pass1Res.stderr);
  const inputI = parseFloat(pass1Measurements.input_i);
  const inputTp = parseFloat(pass1Measurements.input_tp);
  const inputLra = parseFloat(pass1Measurements.input_lra);
  const targetOffset = parseFloat(pass1Measurements.target_offset);

  if (!Number.isFinite(inputI) || inputI <= -70.0) {
    throw new Error(
      `Assembled audio is silent or near-silent (${pass1Measurements.input_i} LUFS). Cannot normalize silence.`
    );
  }

  if (Number.isFinite(inputTp) && inputTp >= -0.05) {
    notes.push(
      `Input true peak was at or near 0 dBTP (${inputTp.toFixed(2)} dBTP); loudnorm pulled it down to target ceiling.`
    );
  }

  ctx.onProgress('loudnorm_pass1', 100, `Measured input: ${inputI.toFixed(2)} LUFS, TP ${inputTp.toFixed(2)} dBTP.`);

  // Determine whether linear normalization can be applied cleanly without pushing peaks over -1.0 dBTP ceiling
  // or if we must fall back to linear=false (§6 Rules for Pass 2)
  const linearGainDb = -16.0 - inputI + (Number.isFinite(targetOffset) ? targetOffset : 0);
  const projectedLinearTp = inputTp + linearGainDb;
  const requestLinear = projectedLinearTp <= -1.0 && inputLra <= 11.0;

  const masteredWavPath = path.join(ctx.tempDir, 'mastered.wav');
  const loudnormFilter = [
    'loudnorm=I=-16:TP=-1.0:LRA=11',
    `measured_I=${pass1Measurements.input_i}`,
    `measured_TP=${pass1Measurements.input_tp}`,
    `measured_LRA=${pass1Measurements.input_lra}`,
    `measured_thresh=${pass1Measurements.input_thresh}`,
    `offset=${pass1Measurements.target_offset}`,
    `linear=${requestLinear ? 'true' : 'false'}`,
    'print_format=json',
  ].join(':');

  ctx.onProgress(
    'loudnorm_pass2',
    0,
    `Loudnorm Pass 2: Applying ${requestLinear ? 'linear' : 'dynamic'} normalization to -16 LUFS...`
  );

  const pass2Args = [
    '-y',
    '-hide_banner',
    '-i',
    assembledWavPath,
    '-vn',
    '-af',
    loudnormFilter,
    '-ar',
    '44100',
    masteredWavPath,
  ];

  const pass2Res = await runBinary(ctx.ffmpegPath, pass2Args, {
    onLog: ctx.onLog,
    signal: ctx.signal,
    onProgressSeconds: (sec) => {
      if (expectedDurationSeconds > 0) {
        const pct = Math.min(99, Math.round((sec / expectedDurationSeconds) * 100));
        ctx.onProgress(
          'loudnorm_pass2',
          pct,
          `Normalizing audio (${sec.toFixed(1)}s / ${expectedDurationSeconds.toFixed(1)}s)...`
        );
      }
    },
  });

  if (pass2Res.exitCode !== 0 || !fs.existsSync(masteredWavPath)) {
    throw new Error(`Loudnorm Pass 2 failed (exit code ${pass2Res.exitCode}).`);
  }

  let pass2Measurements = undefined;
  try {
    pass2Measurements = parseLoudnormJson(pass2Res.stderr);
  } catch {
    // Non-fatal if JSON not parsed on pass 2, though print_format=json prints it
  }

  const appliedLinear =
    requestLinear && (!pass2Measurements || pass2Measurements.normalization_type === 'linear');

  if (!appliedLinear) {
    notes.push(
      'Loudness was achieved dynamically because the source was too dynamic for a clean linear gain.'
    );
  }

  ctx.onProgress('loudnorm_pass2', 100, 'Mastered WAV created.');

  return {
    masteredWavPath,
    pass1Measurements,
    pass2Measurements,
    appliedLinear,
    usedLimiterFallback: false,
    notes,
  };
}
