import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  BuildPipelineInput,
  BuildPipelineResult,
  DeliverableOutput,
  StageContext,
} from './types';
import { validateTimeline } from './timeline';
import { runAssembleStage } from './assemble';
import { runLoudnormStage } from './loudnorm';
import { runEncodeStage } from './encode';
import { runVerifyStage } from './verify';
import { runTranscribeStage } from './transcribe';
import { runBinary } from './subprocess';

export interface ExecutePipelineOptions {
  ffmpegPath: string;
  ffprobePath: string;
  whisperCliPath?: string;
  whisperModelPath?: string;
  whisperVadModelPath?: string;
  onProgress?: (stage: string, percent: number, detail: string) => void;
  onLog?: (line: string) => void;
  signal?: AbortSignal;
}

export function checkDirectoryWritable(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
  const probeFile = path.join(
    dirPath,
    `.write-test-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`
  );
  fs.writeFileSync(probeFile, 'ok');
  fs.unlinkSync(probeFile);
}

export function resolveNonOverwritingOutputPath(
  requestedPath: string,
  allowOverwrite = false
): string {
  if (allowOverwrite || !fs.existsSync(requestedPath)) {
    return requestedPath;
  }
  const dir = path.dirname(requestedPath);
  const ext = path.extname(requestedPath);
  const base = path.basename(requestedPath, ext);
  let counter = 2;
  while (true) {
    const candidate = path.join(dir, `${base} (v${counter})${ext}`);
    if (!fs.existsSync(candidate)) {
      return candidate;
    }
    counter++;
  }
}

export async function executePodcastBuildPipeline(
  input: BuildPipelineInput,
  options: ExecutePipelineOptions
): Promise<BuildPipelineResult> {
  const logLines: string[] = [];
  const notes: string[] = [];
  const warnings: string[] = [];
  const outputs: DeliverableOutput[] = [];
  const companionFiles: BuildPipelineResult['companionFiles'] = {};

  const appendLog = (line: string) => {
    logLines.push(line);
    options.onLog?.(line);
  };

  const crossfadeMs = input.crossfadeMs ?? 30;
  const abortController = new AbortController();
  if (options.signal) {
    if (options.signal.aborted) {
      abortController.abort();
    } else {
      options.signal.addEventListener('abort', () => abortController.abort(), { once: true });
    }
  }

  // 1. Validate timeline & required metadata
  const validation = validateTimeline(input.segments, crossfadeMs);
  warnings.push(...validation.warnings);

  if (!validation.canBuild) {
    return {
      success: false,
      error: validation.errors.join(' '),
      notes,
      warnings,
      intermediateFiles: {},
      outputs,
      logLines,
    };
  }

  if (!input.metadata.title || !input.metadata.title.trim()) {
    return {
      success: false,
      error: 'Episode title is required before exporting.',
      notes,
      warnings,
      intermediateFiles: {},
      outputs,
      logLines,
    };
  }

  for (const seg of input.segments) {
    if (seg.probe?.isHotPeak) {
      notes.push(
        `Input "${seg.probe.fileName}" had true peak at ${seg.probe.truePeakDbtp.toFixed(2)} dBTP; loudnorm pulled it down.`
      );
    }
  }

  // 2. Verify writability of temp and output directories
  const outputDir = path.dirname(input.outputFilePath);
  try {
    checkDirectoryWritable(os.tmpdir());
    checkDirectoryWritable(outputDir);
  } catch (err: any) {
    return {
      success: false,
      error: `Output or temp folder is not writable: ${err?.message || 'permission denied'}`,
      notes,
      warnings,
      intermediateFiles: {},
      outputs,
      logLines,
    };
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podcast-builder-'));
  appendLog(`Created build workspace: ${tempDir}`);

  const ctx: StageContext = {
    tempDir,
    ffmpegPath: options.ffmpegPath,
    ffprobePath: options.ffprobePath,
    whisperCliPath: options.whisperCliPath,
    whisperModelPath: options.whisperModelPath,
    whisperVadModelPath: options.whisperVadModelPath,
    onProgress: (stage, pct, detail) => {
      options.onProgress?.(stage, pct, detail);
    },
    onLog: appendLog,
    signal: abortController.signal,
  };

  let assembledWavPath: string | undefined;
  let masteredWavPath: string | undefined;
  let currentOutputMp3Path: string | undefined;

  try {
    // Stage 1: Assemble (with optional Content Splitter atrim and Silence Trimming silenceremove)
    const assembleRes = await runAssembleStage(
      ctx,
      input.segments,
      input.encoding,
      crossfadeMs,
      input.silenceTrim
    );
    assembledWavPath = assembleRes.assembledWavPath;
    warnings.push(...assembleRes.warnings);

    if (input.silenceTrim?.enabled) {
      notes.push(
        `Silence trimming enabled (threshold ${input.silenceTrim.thresholdDb} dB): removed ${assembleRes.trimmedSilenceSeconds.toFixed(2)}s of dead air.`
      );
    }

    // Stage 2: Master / Two-Pass Loudnorm (produces mastered.wav)
    const loudnormRes = await runLoudnormStage(
      ctx,
      assembledWavPath,
      assembleRes.durationSeconds
    );
    masteredWavPath = loudnormRes.masteredWavPath;
    notes.push(...loudnormRes.notes);

    // Stage 3: Encode (consumes mastered.wav -> produces episode.mp3 + optional .chapters.json)
    currentOutputMp3Path = input.outputFilePath;
    const chaptersList = input.chapters ?? [];
    const encodeRes = await runEncodeStage(
      ctx,
      masteredWavPath,
      input.encoding,
      input.metadata,
      currentOutputMp3Path,
      assembleRes.durationSeconds,
      chaptersList
    );
    notes.push(...encodeRes.notes);
    warnings.push(...encodeRes.warnings);
    if (encodeRes.chaptersJsonPath) {
      companionFiles.chaptersJsonPath = encodeRes.chaptersJsonPath;
      notes.push(
        `Embedded ${encodeRes.chaptersEmbeddedCount} ID3v2.3 chapters into MP3 and exported Podcasting 2.0 JSON chapters (${path.basename(encodeRes.chaptersJsonPath)}).`
      );
    }

    // Stage 4: Verify
    let verifyRes = await runVerifyStage(
      ctx,
      currentOutputMp3Path,
      input.encoding,
      input.metadata,
      encodeRes.coverArtEmbedded,
      assembleRes.durationSeconds,
      encodeRes.chaptersEmbeddedCount
    );

    const failedTruePeak = verifyRes.truePeakDbtp > -0.9;
    const failedLoudnessDrift = Math.abs(verifyRes.integratedLufs - -16.0) > 0.5;

    if ((failedTruePeak || failedLoudnessDrift) && masteredWavPath) {
      const gainTrimDb = Math.max(-1.5, Math.min(1.5, -16.0 - verifyRes.integratedLufs));
      const overshootDb = Math.max(0.6, verifyRes.truePeakDbtp - -1.0 + 0.5);
      const limiterCeilingDb = Math.max(-2.6, Math.min(-1.6, -1.2 - overshootDb));

      appendLog(
        `[LIMITER FALLBACK] Post-MP3 verification measured ${verifyRes.integratedLufs.toFixed(2)} LUFS / ${verifyRes.truePeakDbtp.toFixed(2)} dBTP. Applying 192 kHz oversampled alimiter pass (volume=${gainTrimDb.toFixed(2)}dB, limit=${limiterCeilingDb.toFixed(2)}dB) to mastered.wav as permitted by §6.`
      );
      notes.push(
        `Applied post-loudnorm alimiter ceiling pass (logged per §6) because MP3 encoding reconstructed true peak at ${verifyRes.truePeakDbtp.toFixed(2)} dBTP.`
      );

      const limitedWavPath = path.join(tempDir, 'mastered_limited.wav');
      const filterChain = `volume=${gainTrimDb.toFixed(2)}dB,aresample=192000,alimiter=limit=${limiterCeilingDb.toFixed(2)}dB:attack=1:release=10:level=false,aresample=44100`;
      const limitRes = await runBinary(
        ctx.ffmpegPath,
        [
          '-y',
          '-hide_banner',
          '-i',
          masteredWavPath,
          '-vn',
          '-af',
          filterChain,
          '-ar',
          '44100',
          limitedWavPath,
        ],
        { onLog: appendLog, signal: ctx.signal }
      );

      if (limitRes.exitCode === 0 && fs.existsSync(limitedWavPath)) {
        fs.copyFileSync(limitedWavPath, masteredWavPath);
        await runEncodeStage(
          ctx,
          masteredWavPath,
          input.encoding,
          input.metadata,
          currentOutputMp3Path,
          assembleRes.durationSeconds,
          chaptersList
        );
        verifyRes = await runVerifyStage(
          ctx,
          currentOutputMp3Path,
          input.encoding,
          input.metadata,
          encodeRes.coverArtEmbedded,
          assembleRes.durationSeconds,
          encodeRes.chaptersEmbeddedCount
        );
      }
    }

    outputs.push(verifyRes);

    // Stage 5 (Optional): Local Whisper Transcript (SRT + VTT) & Show Notes Draft
    if (input.transcription?.enabled && masteredWavPath) {
      const transRes = await runTranscribeStage(
        ctx,
        masteredWavPath,
        currentOutputMp3Path,
        input.metadata,
        verifyRes.duration || assembleRes.durationSeconds,
        chaptersList,
        input.transcription.language || 'en'
      );
      companionFiles.srtPath = transRes.srtPath;
      companionFiles.vttPath = transRes.vttPath;
      companionFiles.showNotesPath = transRes.showNotesPath;
      companionFiles.showNotesMarkdown = transRes.showNotesMarkdown;
      notes.push(
        `Generated local Whisper transcripts (${path.basename(transRes.srtPath)}, ${path.basename(transRes.vttPath)}) and Show Notes draft (${path.basename(transRes.showNotesPath)}).`
      );
    }

    if (!verifyRes.verified) {
      appendLog(`Verification failed. Temp files retained at: ${tempDir}`);
      return {
        success: false,
        tempDir,
        error: `Verification failed: ${verifyRes.verificationFailures.join(' ')}`,
        notes: Array.from(new Set(notes)),
        warnings: Array.from(new Set(warnings)),
        intermediateFiles: {
          assembledWav: assembledWavPath,
          masteredWav: masteredWavPath,
        },
        outputs,
        companionFiles,
        logLines,
      };
    }

    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
      appendLog(`Cleaned up temporary build workspace: ${tempDir}`);
    } catch {
      // Ignore cleanup errors
    }

    return {
      success: true,
      notes: Array.from(new Set(notes)),
      warnings: Array.from(new Set(warnings)),
      intermediateFiles: {},
      outputs,
      companionFiles,
      logLines,
    };
  } catch (err: any) {
    if (err?.name === 'AbortError' || abortController.signal.aborted) {
      appendLog('Build cancelled by user. Cleaning up partial output and temp files...');
      if (currentOutputMp3Path && fs.existsSync(currentOutputMp3Path)) {
        try {
          fs.unlinkSync(currentOutputMp3Path);
        } catch {
          // Ignore
        }
      }
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // Ignore
      }
      return {
        success: false,
        cancelled: true,
        error: 'Build cancelled by user.',
        notes,
        warnings,
        intermediateFiles: {},
        outputs: [],
        logLines,
      };
    }

    appendLog(`ERROR: ${err?.message || String(err)}`);
    appendLog(`Temporary files retained for debugging at: ${tempDir}`);
    return {
      success: false,
      tempDir,
      error: err?.message || 'Build failed due to an unexpected error.',
      notes,
      warnings,
      intermediateFiles: {
        assembledWav: assembledWavPath,
        masteredWav: masteredWavPath,
      },
      outputs,
      companionFiles,
      logLines,
    };
  }
}
