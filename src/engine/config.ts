import fs from 'fs';
import path from 'path';
import os from 'os';
import { AppConfig } from './types';

export function getDefaultConfig(): AppConfig {
  return {
    introPath: '',
    outroPath: '',
    defaultAdFolder: path.join(os.homedir(), 'Music'),
    defaultCoverArtPath: '',
    showName: 'The Wee Dreamtalker',
    lastProfileId: 'mono_speech',
    lastMonoBitrateKbps: 96,
    lastStereoBitrateKbps: 160,
    lastOutputFolder: path.join(os.homedir(), 'Desktop'),
    crossfadeMs: 30,
    silenceTrimEnabled: false,
    silenceThresholdDb: -45,
    silenceMinDurationSec: 0.6,
    silenceKeepSec: 0.2,
    transcribeEnabled: true,
  };
}

export function loadAppConfig(configFilePath: string): AppConfig {
  const defaults = getDefaultConfig();
  try {
    if (!fs.existsSync(configFilePath)) {
      return defaults;
    }
    const raw = fs.readFileSync(configFilePath, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      introPath: typeof parsed.introPath === 'string' ? parsed.introPath : defaults.introPath,
      outroPath: typeof parsed.outroPath === 'string' ? parsed.outroPath : defaults.outroPath,
      defaultAdFolder:
        typeof parsed.defaultAdFolder === 'string' ? parsed.defaultAdFolder : defaults.defaultAdFolder,
      defaultCoverArtPath:
        typeof parsed.defaultCoverArtPath === 'string'
          ? parsed.defaultCoverArtPath
          : defaults.defaultCoverArtPath,
      showName: typeof parsed.showName === 'string' ? parsed.showName : defaults.showName,
      lastProfileId:
        parsed.lastProfileId === 'stereo_music' ? 'stereo_music' : 'mono_speech',
      lastMonoBitrateKbps:
        typeof parsed.lastMonoBitrateKbps === 'number' &&
        parsed.lastMonoBitrateKbps >= 96 &&
        parsed.lastMonoBitrateKbps <= 128
          ? parsed.lastMonoBitrateKbps
          : 96,
      lastStereoBitrateKbps:
        typeof parsed.lastStereoBitrateKbps === 'number' &&
        parsed.lastStereoBitrateKbps >= 128 &&
        parsed.lastStereoBitrateKbps <= 192
          ? parsed.lastStereoBitrateKbps
          : 160,
      lastOutputFolder:
        typeof parsed.lastOutputFolder === 'string' && parsed.lastOutputFolder
          ? parsed.lastOutputFolder
          : defaults.lastOutputFolder,
      crossfadeMs:
        typeof parsed.crossfadeMs === 'number' && parsed.crossfadeMs >= 0 && parsed.crossfadeMs <= 500
          ? parsed.crossfadeMs
          : 30,
      silenceTrimEnabled:
        typeof parsed.silenceTrimEnabled === 'boolean'
          ? parsed.silenceTrimEnabled
          : defaults.silenceTrimEnabled,
      silenceThresholdDb:
        typeof parsed.silenceThresholdDb === 'number'
          ? parsed.silenceThresholdDb
          : defaults.silenceThresholdDb,
      silenceMinDurationSec:
        typeof parsed.silenceMinDurationSec === 'number'
          ? parsed.silenceMinDurationSec
          : defaults.silenceMinDurationSec,
      silenceKeepSec:
        typeof parsed.silenceKeepSec === 'number'
          ? parsed.silenceKeepSec
          : defaults.silenceKeepSec,
      transcribeEnabled:
        typeof parsed.transcribeEnabled === 'boolean'
          ? parsed.transcribeEnabled
          : defaults.transcribeEnabled,
    };
  } catch {
    return defaults;
  }
}

export function saveAppConfig(configFilePath: string, patch: Partial<AppConfig>): AppConfig {
  const current = loadAppConfig(configFilePath);
  const updated: AppConfig = {
    ...current,
    ...patch,
  };
  const dir = path.dirname(configFilePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(configFilePath, JSON.stringify(updated, null, 2), 'utf8');
  return updated;
}

export function sanitizeFilename(title: string): string {
  const cleaned = title
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/\.+$/g, '')
    .trim();
  return cleaned || 'episode';
}
