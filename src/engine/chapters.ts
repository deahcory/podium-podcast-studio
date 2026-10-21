import fs from 'fs';
import { ChapterMarker, EpisodeMetadata, TimelineSegment } from './types';
import { getSegmentEffectiveDuration } from './timeline';

export function normalizeChapters(
  chapters: ChapterMarker[],
  totalDurationSeconds: number
): ChapterMarker[] {
  if (!chapters || chapters.length === 0) return [];

  const sorted = [...chapters]
    .filter((c) => c.title && c.title.trim().length > 0 && Number.isFinite(c.startTimeSec))
    .map((c) => ({
      ...c,
      startTimeSec: Math.max(0, Math.min(totalDurationSeconds, c.startTimeSec)),
      title: c.title.trim(),
    }))
    .sort((a, b) => a.startTimeSec - b.startTimeSec);

  const totalSec = Math.max(0.1, totalDurationSeconds);
  return sorted.map((ch, idx) => {
    const nextStart = idx < sorted.length - 1 ? sorted[idx + 1].startTimeSec : totalSec;
    const endSec = Math.max(ch.startTimeSec + 0.05, nextStart);
    return {
      ...ch,
      endTimeSec: Math.min(totalSec, endSec),
    };
  });
}

export function generateTimelineChapters(
  segments: TimelineSegment[],
  crossfadeMs = 30
): ChapterMarker[] {
  const validSegments = segments.filter((s) => s.probe?.valid && getSegmentEffectiveDuration(s) > 0);
  if (validSegments.length === 0) return [];

  const crossfadeSec = crossfadeMs / 1000;
  const chapters: ChapterMarker[] = [];
  let cursorSec = 0;
  let adCounter = 1;
  let contentCounter = 1;
  const totalContentParts = validSegments.filter((s) => s.type === 'content').length;

  for (let i = 0; i < validSegments.length; i++) {
    const seg = validSegments[i];
    const segDur = getSegmentEffectiveDuration(seg);

    let defaultTitle = 'Segment';
    if (seg.type === 'intro') {
      defaultTitle = 'Introduction';
    } else if (seg.type === 'outro') {
      defaultTitle = 'Outro & Credits';
    } else if (seg.type === 'ad') {
      defaultTitle = `Sponsor Break ${adCounter++}`;
    } else if (seg.type === 'content') {
      if (seg.partLabel) {
        defaultTitle = seg.partLabel;
      } else if (totalContentParts > 1) {
        defaultTitle = `Episode Part ${contentCounter++}`;
      } else {
        defaultTitle = 'Main Episode';
      }
    }

    chapters.push({
      id: `ch-${i}-${Date.now()}`,
      startTimeSec: Number(cursorSec.toFixed(2)),
      title: defaultTitle,
    });

    if (i < validSegments.length - 1) {
      const nextDur = getSegmentEffectiveDuration(validSegments[i + 1]);
      if (cursorSec + segDur < crossfadeSec * 2 || nextDur < crossfadeSec * 2) {
        cursorSec += segDur;
      } else {
        cursorSec += segDur - crossfadeSec;
      }
    } else {
      cursorSec += segDur;
    }
  }

  return normalizeChapters(chapters, cursorSec);
}

function escapeFfmetadataValue(val: string): string {
  return val
    .replace(/\\/g, '\\\\')
    .replace(/=/g, '\\=')
    .replace(/;/g, '\\;')
    .replace(/#/g, '\\#')
    .replace(/\r?\n/g, '\\n');
}

export function buildFfmetadataFileContent(
  metadata: EpisodeMetadata,
  chapters: ChapterMarker[],
  totalDurationSeconds: number
): string {
  const lines: string[] = [';FFMETADATA1'];
  lines.push(`title=${escapeFfmetadataValue(metadata.title.trim())}`);
  lines.push(`artist=${escapeFfmetadataValue(metadata.artist.trim())}`);
  lines.push(`album_artist=${escapeFfmetadataValue(metadata.artist.trim())}`);
  lines.push(`album=${escapeFfmetadataValue(metadata.album.trim())}`);
  lines.push(`genre=${escapeFfmetadataValue(metadata.genre.trim() || 'Podcast')}`);

  if (metadata.track && metadata.track.trim().length > 0) {
    lines.push(`track=${escapeFfmetadataValue(metadata.track.trim())}`);
  }
  if (metadata.date && metadata.date.trim().length > 0) {
    lines.push(`date=${escapeFfmetadataValue(metadata.date.trim())}`);
  }

  const normalized = normalizeChapters(chapters, totalDurationSeconds);
  for (const ch of normalized) {
    const startMs = Math.max(0, Math.round(ch.startTimeSec * 1000));
    const endMs = Math.max(startMs + 50, Math.round((ch.endTimeSec ?? totalDurationSeconds) * 1000));
    lines.push('');
    lines.push('[CHAPTER]');
    lines.push('TIMEBASE=1/1000');
    lines.push(`START=${startMs}`);
    lines.push(`END=${endMs}`);
    lines.push(`title=${escapeFfmetadataValue(ch.title)}`);
  }

  lines.push('');
  return lines.join('\n');
}

export function writePodcasting20ChaptersJson(
  outputMp3Path: string,
  metadata: EpisodeMetadata,
  chapters: ChapterMarker[],
  totalDurationSeconds: number
): string | undefined {
  const normalized = normalizeChapters(chapters, totalDurationSeconds);
  if (normalized.length === 0) return undefined;

  const jsonPath = outputMp3Path.replace(/\.mp3$/i, '') + '.chapters.json';
  const payload = {
    version: '1.2.0',
    title: metadata.title.trim(),
    author: metadata.artist.trim(),
    podcastName: metadata.album.trim(),
    chapters: normalized.map((ch) => {
      const item: Record<string, any> = {
        startTime: Number(ch.startTimeSec.toFixed(2)),
        title: ch.title,
      };
      if (ch.endTimeSec !== undefined) {
        item.endTime = Number(ch.endTimeSec.toFixed(2));
      }
      if (ch.url && ch.url.trim()) {
        item.url = ch.url.trim();
      }
      if (ch.toc === false) {
        item.toc = false;
      }
      return item;
    }),
  };

  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2), 'utf8');
  return jsonPath;
}
