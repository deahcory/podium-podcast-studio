import fs from 'fs';
import path from 'path';
import {
  ChapterMarker,
  EncodeStageResult,
  EncodingSettings,
  EpisodeMetadata,
  StageContext,
} from './types';
import { runBinary } from './subprocess';
import { probeCoverImage } from './probe';
import {
  buildFfmetadataFileContent,
  normalizeChapters,
  writePodcasting20ChaptersJson,
} from './chapters';

export async function runEncodeStage(
  ctx: StageContext,
  masteredWavPath: string,
  encoding: EncodingSettings,
  metadata: EpisodeMetadata,
  outputMp3Path: string,
  expectedDurationSeconds: number,
  chapters: ChapterMarker[] = []
): Promise<EncodeStageResult> {
  if (!fs.existsSync(masteredWavPath)) {
    throw new Error(`file not found: ${path.basename(masteredWavPath)}`);
  }

  const title = metadata.title.trim();
  if (!title) {
    throw new Error('Episode title is required before encoding.');
  }

  const notes: string[] = [];
  const warnings: string[] = [];
  let useCoverArt = false;

  if (metadata.coverArtPath && metadata.coverArtPath.trim().length > 0) {
    const coverCheck = await probeCoverImage(ctx.ffprobePath, metadata.coverArtPath);
    if (coverCheck.valid) {
      useCoverArt = true;
    } else {
      warnings.push(
        coverCheck.error ||
          `Corrupt cover image "${path.basename(metadata.coverArtPath)}": could not be read as JPG/PNG. Proceeding with text tags only.`
      );
      notes.push('no cover art embedded');
    }
  } else {
    notes.push('no cover art embedded');
  }

  const normalizedChapters = normalizeChapters(chapters, expectedDurationSeconds);
  let ffmetadataPath: string | undefined;
  let chaptersJsonPath: string | undefined;

  if (normalizedChapters.length > 0) {
    ffmetadataPath = path.join(ctx.tempDir, 'ffmetadata.txt');
    const ffmetaContent = buildFfmetadataFileContent(
      metadata,
      normalizedChapters,
      expectedDurationSeconds
    );
    fs.writeFileSync(ffmetadataPath, ffmetaContent, 'utf8');
    chaptersJsonPath = writePodcasting20ChaptersJson(
      outputMp3Path,
      metadata,
      normalizedChapters,
      expectedDurationSeconds
    );
  }

  const args: string[] = ['-y', '-hide_banner', '-i', masteredWavPath];

  let nextInputIdx = 1;
  let coverInputIdx = -1;
  let ffmetaInputIdx = -1;

  if (useCoverArt && metadata.coverArtPath) {
    coverInputIdx = nextInputIdx++;
    args.push('-i', metadata.coverArtPath);
  }
  if (ffmetadataPath) {
    ffmetaInputIdx = nextInputIdx++;
    args.push('-f', 'ffmetadata', '-i', ffmetadataPath);
  }

  args.push('-map', '0:a');
  if (coverInputIdx !== -1) {
    args.push('-map', `${coverInputIdx}:v`);
  }
  if (ffmetaInputIdx !== -1) {
    args.push('-map_metadata', String(ffmetaInputIdx), '-map_chapters', String(ffmetaInputIdx));
  }

  args.push(
    '-codec:a',
    'libmp3lame',
    '-b:a',
    `${encoding.bitrateKbps}k`,
    '-ac',
    String(encoding.channels),
    '-ar',
    '44100',
    '-write_xing',
    '0'
  );

  if (useCoverArt) {
    args.push(
      '-codec:v',
      'copy',
      '-disposition:v',
      'attached_pic',
      '-metadata:s:v',
      'title=Album cover',
      '-metadata:s:v',
      'comment=Cover (front)'
    );
  } else {
    args.push('-vn');
  }

  args.push('-id3v2_version', '3');
  args.push('-metadata', `title=${title}`);
  args.push('-metadata', `artist=${metadata.artist.trim()}`);
  args.push('-metadata', `album_artist=${metadata.artist.trim()}`);
  args.push('-metadata', `album=${metadata.album.trim()}`);
  args.push('-metadata', `genre=${metadata.genre.trim() || 'Podcast'}`);

  if (metadata.track && metadata.track.trim().length > 0) {
    args.push('-metadata', `track=${metadata.track.trim()}`);
  }
  if (metadata.date && metadata.date.trim().length > 0) {
    args.push('-metadata', `date=${metadata.date.trim()}`);
  }

  args.push(outputMp3Path);

  ctx.onProgress(
    'encode',
    0,
    `Encoding CBR ${encoding.bitrateKbps} kbps ${encoding.channels === 1 ? 'Mono' : 'Stereo'} MP3${
      normalizedChapters.length > 0 ? ` + ${normalizedChapters.length} Chapters` : ''
    }...`
  );

  const res = await runBinary(ctx.ffmpegPath, args, {
    onLog: ctx.onLog,
    signal: ctx.signal,
    onProgressSeconds: (sec) => {
      if (expectedDurationSeconds > 0) {
        const pct = Math.min(99, Math.round((sec / expectedDurationSeconds) * 100));
        ctx.onProgress(
          'encode',
          pct,
          `Encoding MP3 (${sec.toFixed(1)}s / ${expectedDurationSeconds.toFixed(1)}s)...`
        );
      }
    },
  });

  if (res.exitCode !== 0 || !fs.existsSync(outputMp3Path)) {
    throw new Error(`MP3 encoding failed (exit code ${res.exitCode}).`);
  }

  ctx.onProgress('encode', 100, 'MP3 encoding complete.');

  return {
    outputMp3Path,
    chaptersJsonPath,
    chaptersEmbeddedCount: normalizedChapters.length,
    coverArtEmbedded: useCoverArt,
    notes,
    warnings,
  };
}
