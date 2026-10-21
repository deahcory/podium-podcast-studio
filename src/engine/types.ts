export type SegmentType = 'intro' | 'content' | 'ad' | 'outro';

export type EncodingProfileId = 'mono_speech' | 'stereo_music';

export interface AudioProbeResult {
  filePath: string;
  fileName: string;
  exists: boolean;
  valid: boolean;
  error?: string;
  duration: number;
  channels: number;
  sampleRate: number;
  codecName: string;
  bitRate?: number;
  fileSize: number;
  integratedLufs: number;
  truePeakDbtp: number;
  lra: number;
  isSilent: boolean;
  isHotPeak: boolean;
}

export interface TimelineSegment {
  id: string;
  type: SegmentType;
  filePath: string;
  probe?: AudioProbeResult;
  /** Optional start trim offset in seconds (used by Content Splitter) */
  trimStart?: number;
  /** Optional end trim offset in seconds (used by Content Splitter) */
  trimEnd?: number;
  /** Optional part label, e.g. "Part 1", "Part 2" */
  partLabel?: string;
}

export interface ChapterMarker {
  id: string;
  startTimeSec: number;
  endTimeSec?: number;
  title: string;
  url?: string;
  toc?: boolean;
}

export interface SilenceTrimSettings {
  enabled: boolean;
  thresholdDb: number;
  minSilenceDurationSec: number;
  keepSilenceSec: number;
}

export interface TranscriptionSettings {
  enabled: boolean;
  language?: string;
}

export interface TimelineValidationResult {
  valid: boolean;
  canBuild: boolean;
  errors: string[];
  warnings: string[];
  totalDurationSeconds: number;
}

export interface EncodingSettings {
  profileId: EncodingProfileId;
  channels: 1 | 2;
  bitrateKbps: number;
}

export interface EpisodeMetadata {
  title: string;
  artist: string;
  album: string;
  genre: string;
  track?: string;
  date?: string;
  coverArtPath?: string;
}

export interface AppConfig {
  introPath: string;
  outroPath: string;
  defaultAdFolder: string;
  defaultCoverArtPath: string;
  showName: string;
  lastProfileId: EncodingProfileId;
  lastMonoBitrateKbps: number;
  lastStereoBitrateKbps: number;
  lastOutputFolder: string;
  crossfadeMs: number;
  silenceTrimEnabled?: boolean;
  silenceThresholdDb?: number;
  silenceMinDurationSec?: number;
  silenceKeepSec?: number;
  transcribeEnabled?: boolean;
}

export interface LoudnormMeasurements {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  output_i: string;
  output_tp: string;
  output_lra: string;
  output_thresh: string;
  normalization_type: string;
  target_offset: string;
}

export interface StageContext {
  tempDir: string;
  ffmpegPath: string;
  ffprobePath: string;
  whisperCliPath?: string;
  whisperModelPath?: string;
  whisperVadModelPath?: string;
  onProgress: (stage: string, percent: number, detail: string) => void;
  onLog: (line: string) => void;
  signal: AbortSignal;
}

export interface AssembleStageResult {
  assembledWavPath: string;
  durationSeconds: number;
  preSilenceTrimDurationSeconds: number;
  trimmedSilenceSeconds: number;
  usedPlainConcatFallback: boolean;
  warnings: string[];
}

export interface LoudnormStageResult {
  masteredWavPath: string;
  pass1Measurements: LoudnormMeasurements;
  pass2Measurements?: LoudnormMeasurements;
  appliedLinear: boolean;
  usedLimiterFallback: boolean;
  notes: string[];
}

export interface EncodeStageResult {
  outputMp3Path: string;
  chaptersJsonPath?: string;
  chaptersEmbeddedCount: number;
  coverArtEmbedded: boolean;
  notes: string[];
  warnings: string[];
}

export interface TranscribeStageResult {
  srtPath: string;
  vttPath: string;
  showNotesPath: string;
  showNotesMarkdown: string;
  transcriptPreview: string;
}

export interface DeliverableOutput {
  kind: 'mp3' | 'mp4' | 'chapters_json' | 'srt' | 'vtt' | 'shownotes_md';
  filePath: string;
  fileSize: number;
  duration: number;
  integratedLufs: number;
  truePeakDbtp: number;
  bitRateKbps: number;
  channels: number;
  sampleRate: number;
  codecName: string;
  coverArtEmbedded: boolean;
  chaptersEmbeddedCount?: number;
  id3Tags: Record<string, string>;
  verified: boolean;
  verificationFailures: string[];
}

export interface BuildPipelineInput {
  segments: TimelineSegment[];
  encoding: EncodingSettings;
  metadata: EpisodeMetadata;
  outputFilePath: string;
  crossfadeMs?: number;
  chapters?: ChapterMarker[];
  silenceTrim?: SilenceTrimSettings;
  transcription?: TranscriptionSettings;
}

export interface BuildPipelineResult {
  success: boolean;
  cancelled?: boolean;
  error?: string;
  tempDir?: string;
  notes: string[];
  warnings: string[];
  intermediateFiles: {
    assembledWav?: string;
    masteredWav?: string;
  };
  outputs: DeliverableOutput[];
  companionFiles?: {
    chaptersJsonPath?: string;
    srtPath?: string;
    vttPath?: string;
    showNotesPath?: string;
    showNotesMarkdown?: string;
  };
  logLines: string[];
}
