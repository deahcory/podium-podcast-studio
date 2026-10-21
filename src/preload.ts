import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { AppConfig, BuildPipelineInput, TimelineSegment } from './engine/types';

contextBridge.exposeInMainWorld('podcastAPI', {
  getConfig: (): Promise<AppConfig> => ipcRenderer.invoke('config:get'),
  saveConfig: (patch: Partial<AppConfig>): Promise<AppConfig> =>
    ipcRenderer.invoke('config:save', patch),

  probeAudio: (filePath: string) => ipcRenderer.invoke('audio:probe', filePath),
  probeCover: (filePath: string) => ipcRenderer.invoke('cover:probe', filePath),

  pickAudioFile: (options?: { title?: string; defaultPath?: string; multiSelections?: boolean }) =>
    ipcRenderer.invoke('dialog:pickAudio', options),
  pickCoverFile: (defaultPath?: string) =>
    ipcRenderer.invoke('dialog:pickCover', defaultPath),
  pickDirectory: (defaultPath?: string) =>
    ipcRenderer.invoke('dialog:pickDirectory', defaultPath),
  pickOutputSavePath: (defaultDir: string, defaultFileName: string) =>
    ipcRenderer.invoke('dialog:pickOutputSave', defaultDir, defaultFileName),

  checkOutputPath: (requestedPath: string) =>
    ipcRenderer.invoke('output:checkPath', requestedPath),
  sanitizeTitle: (title: string): Promise<string> =>
    ipcRenderer.invoke('output:sanitizeTitle', title),
  estimateSize: (durationSeconds: number, bitrateKbps: number, coverArtPath?: string): Promise<number> =>
    ipcRenderer.invoke('output:estimateSize', durationSeconds, bitrateKbps, coverArtPath),

  generateTimelineChapters: (segments: TimelineSegment[], crossfadeMs?: number) =>
    ipcRenderer.invoke('chapters:generateFromTimeline', segments, crossfadeMs),

  startBuild: (input: BuildPipelineInput) =>
    ipcRenderer.invoke('build:start', input),
  cancelBuild: () => ipcRenderer.invoke('build:cancel'),

  generateDemoProject: () => ipcRenderer.invoke('demo:generate'),

  showItemInFolder: (filePath: string) =>
    ipcRenderer.invoke('shell:showItemInFolder', filePath),
  openPath: (targetPath: string) =>
    ipcRenderer.invoke('shell:openPath', targetPath),

  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return (file as any).path || '';
    }
  },

  onBuildProgress: (
    callback: (payload: { stage: string; percent: number; detail: string }) => void
  ) => {
    const listener = (_event: unknown, payload: { stage: string; percent: number; detail: string }) =>
      callback(payload);
    ipcRenderer.on('build:progress', listener);
    return () => ipcRenderer.removeListener('build:progress', listener);
  },

  onBuildLog: (callback: (line: string) => void) => {
    const listener = (_event: unknown, line: string) => callback(line);
    ipcRenderer.on('build:log', listener);
    return () => ipcRenderer.removeListener('build:log', listener);
  },
});
