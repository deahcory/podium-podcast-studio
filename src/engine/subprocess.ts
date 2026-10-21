import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';

export interface RunProcessOptions {
  cwd?: string;
  onLog?: (line: string) => void;
  onProgressSeconds?: (seconds: number) => void;
  onProgressPercent?: (percent: number) => void;
  onStdoutLine?: (line: string) => void;
  signal?: AbortSignal;
}

export interface RunProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

function ensureExecutablePermission(filePath: string): void {
  if (process.platform !== 'win32' && fs.existsSync(filePath)) {
    try {
      fs.chmodSync(filePath, 0o755);
    } catch {
      // Ignore read-only filesystem errors (e.g. mounted DMG / AppImage)
    }
  }
}

export function resolveBundledBinaries(appRootDir: string): {
  ffmpegPath: string;
  ffprobePath: string;
  whisperCliPath: string;
  whisperModelPath: string;
  whisperVadModelPath: string;
} {
  const isWin = process.platform === 'win32';
  const platformFolder = isWin ? 'win32' : process.platform;
  const ffmpegName = isWin ? 'ffmpeg.exe' : 'ffmpeg';
  const ffprobeName = isWin ? 'ffprobe.exe' : 'ffprobe';
  const whisperCliName = isWin ? 'whisper-cli.exe' : 'whisper-cli';

  const electronResourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath;
  const packagedBinRoot =
    electronResourcesPath && fs.existsSync(path.join(electronResourcesPath, 'bin'))
      ? path.join(electronResourcesPath, 'bin')
      : path.join(appRootDir, 'bin');

  const bundledFfmpeg = path.join(packagedBinRoot, platformFolder, ffmpegName);
  const bundledFfprobe = path.join(packagedBinRoot, platformFolder, ffprobeName);
  const bundledWhisperCli = path.join(
    packagedBinRoot,
    platformFolder,
    'whisper',
    'Release',
    whisperCliName
  );

  const modelsDir = path.join(packagedBinRoot, 'models');
  const smallModel = path.join(modelsDir, 'ggml-small.en.bin');
  const baseModel = path.join(modelsDir, 'ggml-base.en.bin');
  const tinyModel = path.join(modelsDir, 'ggml-tiny.en.bin');
  const bundledWhisperModel = fs.existsSync(smallModel)
    ? smallModel
    : fs.existsSync(baseModel)
    ? baseModel
    : tinyModel;
  const bundledWhisperVadModel = path.join(modelsDir, 'ggml-silero-v5.1.2.bin');

  ensureExecutablePermission(bundledFfmpeg);
  ensureExecutablePermission(bundledFfprobe);
  ensureExecutablePermission(bundledWhisperCli);

  return {
    ffmpegPath: fs.existsSync(bundledFfmpeg) ? bundledFfmpeg : ffmpegName,
    ffprobePath: fs.existsSync(bundledFfprobe) ? bundledFfprobe : ffprobeName,
    whisperCliPath: fs.existsSync(bundledWhisperCli) ? bundledWhisperCli : whisperCliName,
    whisperModelPath: bundledWhisperModel,
    whisperVadModelPath: bundledWhisperVadModel,
  };
}

function parseFfmpegTimeToSeconds(line: string): number | null {
  const match = line.match(/time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (match) {
    const hours = parseInt(match[1], 10);
    const minutes = parseInt(match[2], 10);
    const seconds = parseFloat(match[3]);
    return hours * 3600 + minutes * 60 + seconds;
  }
  // Also match Whisper segment timestamps: [00:01:23.450 --> 00:01:28.900]
  const whisperMatch = line.match(
    /\[\d{2}:\d{2}:\d{2}(?:\.\d+)?\s*-->\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)\]/
  );
  if (whisperMatch) {
    const hours = parseInt(whisperMatch[1], 10);
    const minutes = parseInt(whisperMatch[2], 10);
    const seconds = parseFloat(whisperMatch[3]);
    return hours * 3600 + minutes * 60 + seconds;
  }
  return null;
}

function parseWhisperProgressPercent(line: string): number | null {
  const match = line.match(/progress\s*=\s*(\d+)%/i);
  if (!match) return null;
  const pct = parseInt(match[1], 10);
  return Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : null;
}

export function runBinary(
  binPath: string,
  args: string[],
  options: RunProcessOptions = {}
): Promise<RunProcessResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      const err = new Error('Operation cancelled by user');
      err.name = 'AbortError';
      return reject(err);
    }

    const cmdDisplay = `${path.basename(binPath)} ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`;
    options.onLog?.(`$ ${cmdDisplay}`);

    const child = spawn(binPath, args, {
      cwd: options.cwd || undefined,
      shell: false,
      windowsHide: true,
    });

    let stdout = '';
    let stdoutBuffer = '';
    let stderr = '';
    let stderrBuffer = '';

    const onAbort = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore kill errors if already exited
      }
    };

    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stdout += text;
      stdoutBuffer += text;

      const parts = stdoutBuffer.split(/[\r\n]+/);
      stdoutBuffer = parts.pop() ?? '';

      for (const line of parts) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        options.onLog?.(trimmed);
        options.onStdoutLine?.(trimmed);
        if (options.onProgressSeconds) {
          const t = parseFfmpegTimeToSeconds(trimmed);
          if (t !== null) {
            options.onProgressSeconds(t);
          }
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr += text;
      stderrBuffer += text;

      const parts = stderrBuffer.split(/[\r\n]+/);
      stderrBuffer = parts.pop() ?? '';

      for (const line of parts) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        options.onLog?.(trimmed);
        if (options.onProgressPercent) {
          const pct = parseWhisperProgressPercent(trimmed);
          if (pct !== null) {
            options.onProgressPercent(pct);
          }
        }
        if (options.onProgressSeconds) {
          const t = parseFfmpegTimeToSeconds(trimmed);
          if (t !== null) {
            options.onProgressSeconds(t);
          }
        }
      }
    });

    child.on('error', (err) => {
      if (options.signal) {
        options.signal.removeEventListener('abort', onAbort);
      }
      reject(err);
    });

    child.on('close', (code) => {
      if (options.signal) {
        options.signal.removeEventListener('abort', onAbort);
      }
      if (stdoutBuffer.trim()) {
        options.onLog?.(stdoutBuffer.trim());
        options.onStdoutLine?.(stdoutBuffer.trim());
      }
      if (stderrBuffer.trim()) {
        options.onLog?.(stderrBuffer.trim());
      }
      if (options.signal?.aborted) {
        const err = new Error('Operation cancelled by user');
        err.name = 'AbortError';
        return reject(err);
      }
      resolve({
        stdout,
        stderr,
        exitCode: code ?? 1,
      });
    });
  });
}
