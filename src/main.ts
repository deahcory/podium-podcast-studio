import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { resolveBundledBinaries, runBinary } from './engine/subprocess';
import { probeAudioFile, probeCoverImage } from './engine/probe';
import {
  executePodcastBuildPipeline,
  resolveNonOverwritingOutputPath,
} from './engine/pipeline';
import {
  loadAppConfig,
  saveAppConfig,
  sanitizeFilename,
} from './engine/config';
import { estimateMp3SizeBytes } from './engine/timeline';
import { generateTimelineChapters } from './engine/chapters';
import { AppConfig, BuildPipelineInput, TimelineSegment } from './engine/types';

let mainWindow: BrowserWindow | null = null;
let activeBuildAbortController: AbortController | null = null;

function getAppRootDir(): string {
  return path.resolve(__dirname, '..');
}

function getConfigFilePath(): string {
  const currentPath = path.join(app.getPath('userData'), 'podcast-builder-config.json');
  if (!fs.existsSync(currentPath)) {
    const legacyDirs = ['Podcast Episode Builder', 'podcast-builder'];
    for (const dirName of legacyDirs) {
      const legacyPath = path.join(
        path.dirname(app.getPath('userData')),
        dirName,
        'podcast-builder-config.json'
      );
      if (fs.existsSync(legacyPath)) {
        try {
          fs.mkdirSync(path.dirname(currentPath), { recursive: true });
          fs.copyFileSync(legacyPath, currentPath);
          break;
        } catch {
          // Ignore migration copy error
        }
      }
    }
  }
  return currentPath;
}

function createWindow(): void {
  const iconFile = path.join(
    getAppRootDir(),
    'build',
    process.platform === 'win32' ? 'icon.ico' : 'icon.png'
  );
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 920,
    minWidth: 1020,
    minHeight: 720,
    backgroundColor: '#0b0f17',
    icon: fs.existsSync(iconFile) ? iconFile : undefined,
    title: 'Podium Podcast Studio — Offline Mastering, Splitter, Chapters & Whisper Studio',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const htmlPath = path.join(getAppRootDir(), 'src', 'ui', 'index.html');
  mainWindow.loadFile(htmlPath);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  const {
    ffmpegPath,
    ffprobePath,
    whisperCliPath,
    whisperModelPath,
    whisperVadModelPath,
  } = resolveBundledBinaries(getAppRootDir());

  ipcMain.handle('config:get', () => {
    return loadAppConfig(getConfigFilePath());
  });

  ipcMain.handle('config:save', (_event, patch: Partial<AppConfig>) => {
    return saveAppConfig(getConfigFilePath(), patch);
  });

  ipcMain.handle('audio:probe', async (_event, filePath: string) => {
    return probeAudioFile(ffprobePath, ffmpegPath, filePath);
  });

  ipcMain.handle('cover:probe', async (_event, filePath: string) => {
    const res = await probeCoverImage(ffprobePath, filePath);
    let dataUrl: string | undefined;
    if (res.valid && fs.existsSync(filePath)) {
      try {
        const buf = fs.readFileSync(filePath);
        const mime = res.codecName === 'png' ? 'image/png' : 'image/jpeg';
        dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
      } catch {
        // Ignore preview read error
      }
    }
    return { ...res, filePath, fileName: path.basename(filePath), dataUrl };
  });

  ipcMain.handle(
    'dialog:pickAudio',
    async (
      _event,
      options?: { title?: string; defaultPath?: string; multiSelections?: boolean }
    ) => {
      if (!mainWindow) return [];
      const properties: ('openFile' | 'multiSelections')[] = ['openFile'];
      if (options?.multiSelections) {
        properties.push('multiSelections');
      }
      const res = await dialog.showOpenDialog(mainWindow, {
        title: options?.title || 'Select Audio File',
        defaultPath: options?.defaultPath || undefined,
        properties,
        filters: [
          {
            name: 'Audio Files (MP3, WAV, M4A, AAC, FLAC, OGG, Opus)',
            extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'],
          },
          { name: 'All Files', extensions: ['*'] },
        ],
      });
      if (res.canceled) return [];
      return res.filePaths;
    }
  );

  ipcMain.handle('dialog:pickCover', async (_event, defaultPath?: string) => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Cover Art (JPG or PNG)',
      defaultPath: defaultPath || undefined,
      properties: ['openFile'],
      filters: [
        { name: 'Images (JPG, PNG)', extensions: ['jpg', 'jpeg', 'png'] },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('dialog:pickDirectory', async (_event, defaultPath?: string) => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Folder',
      defaultPath: defaultPath || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle(
    'dialog:pickOutputSave',
    async (_event, defaultDir: string, defaultFileName: string) => {
      if (!mainWindow) return null;
      const defaultFull = path.join(defaultDir || os.homedir(), defaultFileName || 'episode.mp3');
      const res = await dialog.showSaveDialog(mainWindow, {
        title: 'Choose Output MP3 Location',
        defaultPath: defaultFull,
        filters: [{ name: 'MP3 Audio', extensions: ['mp3'] }],
      });
      if (res.canceled || !res.filePath) return null;
      return res.filePath;
    }
  );

  ipcMain.handle('output:checkPath', (_event, requestedPath: string) => {
    const exists = fs.existsSync(requestedPath);
    const versionedPath = resolveNonOverwritingOutputPath(requestedPath, false);
    return { exists, versionedPath };
  });

  ipcMain.handle('output:sanitizeTitle', (_event, title: string) => {
    return `${sanitizeFilename(title)}.mp3`;
  });

  ipcMain.handle(
    'output:estimateSize',
    (_event, durationSeconds: number, bitrateKbps: number, coverArtPath?: string) => {
      return estimateMp3SizeBytes(durationSeconds, bitrateKbps, coverArtPath);
    }
  );

  ipcMain.handle(
    'chapters:generateFromTimeline',
    (_event, segments: TimelineSegment[], crossfadeMs?: number) => {
      return generateTimelineChapters(segments, crossfadeMs ?? 30);
    }
  );

  ipcMain.handle('build:start', async (_event, input: BuildPipelineInput) => {
    if (activeBuildAbortController) {
      throw new Error('A build is already in progress.');
    }
    activeBuildAbortController = new AbortController();

    try {
      const result = await executePodcastBuildPipeline(input, {
        ffmpegPath,
        ffprobePath,
        whisperCliPath,
        whisperModelPath,
        whisperVadModelPath,
        signal: activeBuildAbortController.signal,
        onProgress: (stage, percent, detail) => {
          mainWindow?.webContents.send('build:progress', { stage, percent, detail });
        },
        onLog: (line) => {
          mainWindow?.webContents.send('build:log', line);
        },
      });
      return result;
    } finally {
      activeBuildAbortController = null;
    }
  });

  ipcMain.handle('build:cancel', () => {
    if (activeBuildAbortController) {
      activeBuildAbortController.abort();
      return true;
    }
    return false;
  });

  ipcMain.handle('demo:generate', async () => {
    const demoDir = path.join(app.getPath('userData'), 'sample-fixtures');
    fs.mkdirSync(demoDir, { recursive: true });

    const introPath = path.join(demoDir, 'fixed_show_intro_48k_stereo.mp3');
    const contentPath = path.join(demoDir, 'raw_episode_recording_44k.wav');
    const ad1Path = path.join(demoDir, 'midroll_sponsor_ad_22k_mono.flac');
    const outroPath = path.join(demoDir, 'fixed_show_outro_44k.m4a');
    const coverPath = path.join(demoDir, 'dreamtalker_cover.jpg');

    if (!fs.existsSync(introPath)) {
      await runBinary(ffmpegPath, [
        '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2.0',
        '-af', 'aformat=channel_layouts=stereo,volume=-18dB',
        '-c:a', 'libmp3lame', '-b:a', '128k', introPath,
      ]);
    }
    if (!fs.existsSync(contentPath)) {
      await runBinary(ffmpegPath, [
        '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=44100:duration=4.5',
        '-af', 'aformat=channel_layouts=stereo,volume=-21dB',
        contentPath,
      ]);
    }
    if (!fs.existsSync(ad1Path)) {
      await runBinary(ffmpegPath, [
        '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=22050:duration=1.8',
        '-af', 'aformat=channel_layouts=mono,volume=-17dB',
        '-c:a', 'flac', ad1Path,
      ]);
    }
    if (!fs.existsSync(outroPath)) {
      await runBinary(ffmpegPath, [
        '-y', '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=44100:duration=2.0',
        '-af', 'aformat=channel_layouts=stereo,volume=-19dB',
        '-c:a', 'aac', '-b:a', '128k', outroPath,
      ]);
    }
    if (!fs.existsSync(coverPath)) {
      await runBinary(ffmpegPath, [
        '-y', '-f', 'lavfi', '-i', 'color=c=0x1e293b:s=600x600:d=1',
        '-frames:v', '1', coverPath,
      ]);
    }

    return {
      introPath,
      contentPath,
      ad1Path,
      outroPath,
      coverPath,
      outputFolder: demoDir,
    };
  });

  ipcMain.handle('shell:showItemInFolder', (_event, filePath: string) => {
    if (filePath && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return true;
    }
    return false;
  });

  ipcMain.handle('shell:openPath', async (_event, targetPath: string) => {
    if (targetPath && fs.existsSync(targetPath)) {
      await shell.openPath(targetPath);
      return true;
    }
    return false;
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
