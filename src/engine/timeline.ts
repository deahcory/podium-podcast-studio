import fs from 'fs';
import path from 'path';
import { TimelineSegment, TimelineValidationResult } from './types';

export function getSegmentEffectiveDuration(seg: TimelineSegment): number {
  const fullDur = seg.probe?.duration ?? 0;
  if (fullDur <= 0) return 0;
  const start = seg.trimStart !== undefined ? Math.max(0, Math.min(fullDur, seg.trimStart)) : 0;
  const end = seg.trimEnd !== undefined ? Math.max(start, Math.min(fullDur, seg.trimEnd)) : fullDur;
  return Math.max(0, end - start);
}

export function calculateTimelineDuration(
  segments: TimelineSegment[],
  crossfadeMs = 30
): number {
  const validSegments = segments.filter(
    (s) => s.probe?.valid && getSegmentEffectiveDuration(s) > 0
  );
  if (validSegments.length === 0) return 0;

  const crossfadeSec = crossfadeMs / 1000;
  let total = getSegmentEffectiveDuration(validSegments[0]);

  for (let i = 1; i < validSegments.length; i++) {
    const nextDur = getSegmentEffectiveDuration(validSegments[i]);
    if (total < crossfadeSec * 2 || nextDur < crossfadeSec * 2) {
      total += nextDur;
    } else {
      total = total + nextDur - crossfadeSec;
    }
  }
  return Math.max(0, total);
}

export function estimateMp3SizeBytes(
  durationSeconds: number,
  bitrateKbps: number,
  coverArtPath?: string
): number {
  if (durationSeconds <= 0) return 0;
  const audioBytes = Math.round((durationSeconds * bitrateKbps * 1000) / 8);
  let coverBytes = 0;
  if (coverArtPath && fs.existsSync(coverArtPath)) {
    try {
      coverBytes = fs.statSync(coverArtPath).size;
    } catch {
      coverBytes = 0;
    }
  }
  const id3OverheadBytes = 4096;
  return audioBytes + coverBytes + id3OverheadBytes;
}

export function validateTimeline(
  segments: TimelineSegment[],
  crossfadeMs = 30
): TimelineValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (segments.length < 3) {
    errors.push('Timeline must contain at least Intro, Content, and Outro.');
  }

  if (segments.length > 0 && segments[0].type !== 'intro') {
    errors.push('Intro segment must always be the first item on the timeline.');
  }
  if (segments.length > 0 && segments[segments.length - 1].type !== 'outro') {
    errors.push('Outro segment must always be the last item on the timeline.');
  }

  const introSegs = segments.filter((s) => s.type === 'intro');
  const outroSegs = segments.filter((s) => s.type === 'outro');
  const contentSegs = segments.filter((s) => s.type === 'content');

  if (introSegs.length !== 1) {
    errors.push('Exactly one Intro segment is required.');
  }
  if (outroSegs.length !== 1) {
    errors.push('Exactly one Outro segment is required.');
  }
  if (contentSegs.length < 1) {
    errors.push('At least one Content episode segment is required between Intro and Outro.');
  }

  for (let i = 1; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (seg.type === 'intro' || seg.type === 'outro') {
      errors.push(`${seg.type.toUpperCase()} cannot be placed inside the timeline body.`);
    }
  }

  for (const seg of segments) {
    const label = seg.partLabel ? `${seg.type.toUpperCase()} (${seg.partLabel})` : seg.type.toUpperCase();
    if (!seg.filePath) {
      errors.push(`${label} segment has no file selected.`);
      continue;
    }
    const name = path.basename(seg.filePath);
    if (!fs.existsSync(seg.filePath)) {
      errors.push(`file not found: ${name} (${label})`);
      continue;
    }
    if (!seg.probe) {
      errors.push(`${label} ("${name}") has not been probed yet.`);
      continue;
    }
    if (!seg.probe.valid) {
      errors.push(seg.probe.error || `${label} ("${name}") is unreadable or invalid.`);
      continue;
    }
    const effDur = getSegmentEffectiveDuration(seg);
    if (effDur <= 0.01) {
      errors.push(`${label} ("${name}") has zero or invalid split duration.`);
      continue;
    }
    if (seg.probe.isSilent) {
      if (seg.type === 'content') {
        errors.push(
          `Content segment "${name}" measures below -70 LUFS (silent or near-silent). Build is blocked because loudnorm on silent content produces invalid results.`
        );
      } else {
        warnings.push(
          `${label} segment "${name}" measures below -70 LUFS (${seg.probe.integratedLufs.toFixed(1)} LUFS / silent).`
        );
      }
    }
    if (seg.probe.isHotPeak) {
      warnings.push(
        `${label} segment "${name}" has hot/clipped input true peak (${seg.probe.truePeakDbtp.toFixed(2)} dBTP). Loudnorm will pull it down.`
      );
    }
    if (effDur < (crossfadeMs / 1000) * 2) {
      warnings.push(
        `${label} segment "${name}" (${(effDur * 1000).toFixed(0)} ms) is shorter than twice the ${crossfadeMs} ms crossfade; plain concat fallback will be used for its join.`
      );
    }
  }

  const totalDurationSeconds = calculateTimelineDuration(segments, crossfadeMs);

  return {
    valid: errors.length === 0,
    canBuild: errors.length === 0,
    errors,
    warnings,
    totalDurationSeconds,
  };
}
