(() => {
  interface AudioProbeInfo {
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

  interface UiTimelineSegment {
    id: string;
    type: 'intro' | 'content' | 'ad' | 'outro';
    filePath: string;
    probe?: AudioProbeInfo;
    trimStart?: number;
    trimEnd?: number;
    partLabel?: string;
  }

  interface UiChapterMarker {
    id: string;
    startTimeSec: number;
    endTimeSec?: number;
    title: string;
    url?: string;
  }

  interface AppConfigState {
    introPath: string;
    outroPath: string;
    defaultAdFolder: string;
    defaultCoverArtPath: string;
    showName: string;
    lastProfileId: 'mono_speech' | 'stereo_music';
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

  const api = (window as any).podcastAPI;

  // 1. Invoker Commands API Feature Detection & Fallback (declarative-dialog-popover-control)
  if (!('commandForElement' in HTMLButtonElement.prototype)) {
    document.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest(
        'button[commandfor][command]'
      ) as HTMLButtonElement | null;
      if (!btn) return;
      const targetId = btn.getAttribute('commandfor');
      const command = btn.getAttribute('command');
      if (!targetId || !command) return;
      const targetEl = document.getElementById(targetId) as HTMLDialogElement | null;
      if (!targetEl) return;
      if (command === 'show-modal' && typeof targetEl.showModal === 'function') {
        targetEl.showModal();
      } else if (command === 'close' && typeof targetEl.close === 'function') {
        targetEl.close();
      }
    });
  }

  // 2. Required Field Feedback ARIA Sync & Fallback (required-field-feedback)
  const exportForm = document.getElementById('export-form') as HTMLFormElement;
  const syncAriaInvalid = (input: HTMLInputElement) => {
    if (!input.checkValidity()) {
      input.setAttribute('aria-invalid', 'true');
    } else {
      input.removeAttribute('aria-invalid');
    }
  };

  exportForm.addEventListener(
    'blur',
    (e) => {
      const target = e.target as HTMLElement;
      if (target && target.matches('input[required]')) {
        syncAriaInvalid(target as HTMLInputElement);
      }
    },
    true
  );

  exportForm.addEventListener('input', (e) => {
    const target = e.target as HTMLElement;
    if (
      target &&
      target.matches('input[required]') &&
      (target as HTMLInputElement).checkValidity()
    ) {
      target.removeAttribute('aria-invalid');
    }
  });

  // 3. Brand-Consistent Range Slider Sync Helper (modern-web-guidance: slider)
  function syncSliderValue(slider: HTMLInputElement, formattedText?: string) {
    slider.style.setProperty('--attr-min', slider.min || '0');
    slider.style.setProperty('--attr-max', slider.max || '100');
    slider.style.setProperty('--control-value', slider.value);
    if (formattedText) {
      slider.setAttribute('aria-valuetext', formattedText);
    }
  }

  // State
  let config: AppConfigState = {
    introPath: '',
    outroPath: '',
    defaultAdFolder: '',
    defaultCoverArtPath: '',
    showName: 'The Wee Dreamtalker',
    lastProfileId: 'mono_speech',
    lastMonoBitrateKbps: 96,
    lastStereoBitrateKbps: 160,
    lastOutputFolder: '',
    crossfadeMs: 30,
    silenceTrimEnabled: false,
    silenceThresholdDb: -45,
    silenceMinDurationSec: 0.6,
    silenceKeepSec: 0.2,
    transcribeEnabled: true,
  };

  let segments: UiTimelineSegment[] = [
    { id: 'seg-intro', type: 'intro', filePath: '' },
    { id: 'seg-content', type: 'content', filePath: '' },
    { id: 'seg-outro', type: 'outro', filePath: '' },
  ];

  let chapters: UiChapterMarker[] = [];

  let coverMode: 'default' | 'override' | 'none' = 'default';
  let episodeCoverOverridePath = '';
  let activeCoverWarning = '';
  let userEditedOutputFilename = false;
  let isBuilding = false;
  let draggedSegmentIndex: number | null = null;
  let currentlyPreviewingSegId = '';
  let currentPreviewEndSec: number | undefined;
  let activeSplitterIndex: number | null = null;
  let importBannerErrors: string[] = [];

  // DOM Elements
  const timelineDropzone = document.getElementById('timeline-dropzone') as HTMLDivElement;
  const timelineListEl = document.getElementById('timeline-list') as HTMLDivElement;
  const timelineAlertsEl = document.getElementById('timeline-alerts') as HTMLDivElement;
  const previewBarEl = document.getElementById('preview-bar') as HTMLDivElement;
  const previewFilenameEl = document.getElementById('preview-filename') as HTMLElement;
  const audioPlayerEl = document.getElementById('segment-audio-player') as HTMLAudioElement;
  const btnStopPreview = document.getElementById('btn-stop-preview') as HTMLButtonElement;

  const btnLoadDemo = document.getElementById('btn-load-demo') as HTMLButtonElement;
  const btnPickContent = document.getElementById('btn-pick-content') as HTMLButtonElement;
  const btnAddAd = document.getElementById('btn-add-ad') as HTMLButtonElement;

  // Chapters DOM
  const chaptersCountBadge = document.getElementById('chapters-count-badge') as HTMLElement;
  const btnAutoChapters = document.getElementById('btn-auto-chapters') as HTMLButtonElement;
  const btnClearChapters = document.getElementById('btn-clear-chapters') as HTMLButtonElement;
  const chapterSlider = document.getElementById('chapter-slider') as HTMLInputElement;
  const chapterSliderReadout = document.getElementById('chapter-slider-readout') as HTMLElement;
  const newChapterTimeInput = document.getElementById('new-chapter-time') as HTMLInputElement;
  const newChapterTitleInput = document.getElementById('new-chapter-title') as HTMLInputElement;
  const newChapterUrlInput = document.getElementById('new-chapter-url') as HTMLInputElement;
  const btnAddChapter = document.getElementById('btn-add-chapter') as HTMLButtonElement;
  const chaptersListEl = document.getElementById('chapters-list') as HTMLDivElement;

  // Content Splitter Modal DOM
  const splitterDialog = document.getElementById('splitter-dialog') as HTMLDialogElement;
  const splitterFilenameEl = document.getElementById('splitter-filename') as HTMLElement;
  const splitterRangeBadge = document.getElementById('splitter-range-badge') as HTMLElement;
  const splitterAudioPlayer = document.getElementById('splitter-audio-player') as HTMLAudioElement;
  const splitterSlider = document.getElementById('splitter-slider') as HTMLInputElement;
  const splitterReadout = document.getElementById('splitter-readout') as HTMLElement;
  const btnSplitterUsePlayhead = document.getElementById(
    'btn-splitter-use-playhead'
  ) as HTMLButtonElement;
  const splitterPart1Info = document.getElementById('splitter-part1-info') as HTMLElement;
  const splitterPart2Info = document.getElementById('splitter-part2-info') as HTMLElement;
  const splitterMidrollPathInput = document.getElementById(
    'splitter-midroll-path'
  ) as HTMLInputElement;
  const btnSplitterPickAd = document.getElementById('btn-splitter-pick-ad') as HTMLButtonElement;
  const btnSplitterClearAd = document.getElementById('btn-splitter-clear-ad') as HTMLButtonElement;
  const btnConfirmSplit = document.getElementById('btn-confirm-split') as HTMLButtonElement;

  // Export Form DOM
  const titleInput = document.getElementById('episode-title') as HTMLInputElement;
  const trackInput = document.getElementById('episode-track') as HTMLInputElement;
  const dateInput = document.getElementById('episode-date') as HTMLInputElement;
  const summaryShowNameEl = document.getElementById('summary-show-name') as HTMLElement;
  const bitrateSelect = document.getElementById('bitrate-select') as HTMLSelectElement;

  const chkSilenceTrim = document.getElementById('chk-silence-trim') as HTMLInputElement;
  const silenceSettingsBox = document.getElementById('silence-settings-box') as HTMLDivElement;
  const silenceThresholdInput = document.getElementById('silence-threshold') as HTMLInputElement;
  const silenceMinDurInput = document.getElementById('silence-min-dur') as HTMLInputElement;
  const silenceKeepDurInput = document.getElementById('silence-keep-dur') as HTMLInputElement;
  const chkTranscribe = document.getElementById('chk-transcribe') as HTMLInputElement;

  const coverThumbEl = document.getElementById('cover-thumb') as HTMLDivElement;
  const coverFilenameEl = document.getElementById('cover-filename') as HTMLDivElement;
  const coverStatusEl = document.getElementById('cover-status') as HTMLDivElement;
  const btnPickEpisodeCover = document.getElementById(
    'btn-pick-episode-cover'
  ) as HTMLButtonElement;
  const btnResetEpisodeCover = document.getElementById(
    'btn-reset-episode-cover'
  ) as HTMLButtonElement;
  const btnClearCover = document.getElementById('btn-clear-cover') as HTMLButtonElement;

  const outputFilenameInput = document.getElementById('output-filename') as HTMLInputElement;
  const outputFolderDisplay = document.getElementById('output-folder-display') as HTMLDivElement;
  const btnBrowseOutput = document.getElementById('btn-browse-output') as HTMLButtonElement;

  const estDurationEl = document.getElementById('est-duration') as HTMLElement;
  const estSizeEl = document.getElementById('est-size') as HTMLElement;
  const btnBuild = document.getElementById('btn-build') as HTMLButtonElement;
  const btnCancelBuild = document.getElementById('btn-cancel-build') as HTMLButtonElement;

  const progressPanel = document.getElementById('progress-panel') as HTMLDivElement;
  const progressStageLabel = document.getElementById('progress-stage-label') as HTMLElement;
  const progressPercentLabel = document.getElementById('progress-percent-label') as HTMLElement;
  const progressFill = document.getElementById('progress-fill') as HTMLDivElement;
  const progressDetail = document.getElementById('progress-detail') as HTMLDivElement;

  const logDetails = document.getElementById('log-details') as HTMLDetailsElement;
  const logCountEl = document.getElementById('log-count') as HTMLElement;
  const ffmpegLogView = document.getElementById('ffmpeg-log-view') as HTMLPreElement;

  const resultPanel = document.getElementById('result-panel') as HTMLElement;
  const resultStatusBadge = document.getElementById('result-status-badge') as HTMLElement;
  const resultBody = document.getElementById('result-body') as HTMLDivElement;

  // Settings Modal Inputs
  const settingsDialog = document.getElementById('settings-dialog') as HTMLDialogElement;
  const settingsShowNameInput = document.getElementById('settings-show-name') as HTMLInputElement;
  const settingsIntroInput = document.getElementById('settings-intro-path') as HTMLInputElement;
  const settingsOutroInput = document.getElementById('settings-outro-path') as HTMLInputElement;
  const settingsAdFolderInput = document.getElementById('settings-ad-folder') as HTMLInputElement;
  const settingsCoverInput = document.getElementById('settings-cover-path') as HTMLInputElement;
  const btnSettingsPickIntro = document.getElementById(
    'btn-settings-pick-intro'
  ) as HTMLButtonElement;
  const btnSettingsPickOutro = document.getElementById(
    'btn-settings-pick-outro'
  ) as HTMLButtonElement;
  const btnSettingsPickAdFolder = document.getElementById(
    'btn-settings-pick-ad-folder'
  ) as HTMLButtonElement;
  const btnSettingsPickCover = document.getElementById(
    'btn-settings-pick-cover'
  ) as HTMLButtonElement;
  const btnSettingsClearCover = document.getElementById(
    'btn-settings-clear-cover'
  ) as HTMLButtonElement;
  const btnSaveSettings = document.getElementById('btn-save-settings') as HTMLButtonElement;

  // Overwrite Dialog
  const overwriteDialog = document.getElementById('overwrite-dialog') as HTMLDialogElement;
  const overwriteMessage = document.getElementById('overwrite-message') as HTMLParagraphElement;
  const btnOverwriteCancel = document.getElementById('btn-overwrite-cancel') as HTMLButtonElement;
  const btnOverwriteOrigin = document.getElementById('btn-overwrite-Origin') as HTMLButtonElement;
  const btnOverwriteVersion = document.getElementById('btn-overwrite-version') as HTMLButtonElement;

  // Formatting Helpers
  function formatDuration(sec: number): string {
    if (!Number.isFinite(sec) || sec <= 0) return '0:00';
    const totalSec = Math.round(sec);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    if (sec < 10) {
      return `${sec.toFixed(2)}s`;
    }
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }

  function formatMmSs(sec: number, includeTenths = false): string {
    if (!Number.isFinite(sec) || sec < 0) return '00:00';
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const remSec = sec % 60;
    const secStr = includeTenths
      ? remSec.toFixed(2).padStart(5, '0')
      : String(Math.round(remSec)).padStart(2, '0');
    if (hrs > 0) {
      return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${secStr}`;
    }
    return `${String(mins).padStart(2, '0')}:${secStr}`;
  }

  function parseMmSs(str: string): number {
    const clean = str.trim();
    if (!clean) return 0;
    const parts = clean.split(':').map((p) => parseFloat(p));
    if (parts.some((n) => !Number.isFinite(n))) return 0;
    if (parts.length === 3) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    }
    return parts[0] || 0;
  }

  function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '—';
    if (bytes < 1024 * 1024) {
      return `${(bytes / 1024).toFixed(1)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toFileUrl(filePath: string): string {
    const normalized = filePath.replace(/\\/g, '/');
    const encoded = normalized
      .split('/')
      .map((part, idx) => (idx === 0 && part.endsWith(':') ? part : encodeURIComponent(part)))
      .join('/');
    return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
  }

  function getSegmentEffectiveDuration(seg: UiTimelineSegment): number {
    const fullDur = seg.probe?.duration ?? 0;
    if (fullDur <= 0) return 0;
    const s = seg.trimStart !== undefined ? Math.max(0, Math.min(fullDur, seg.trimStart)) : 0;
    const e = seg.trimEnd !== undefined ? Math.max(s, Math.min(fullDur, seg.trimEnd)) : fullDur;
    return Math.max(0, e - s);
  }

  function renumberContentParts() {
    const contentSegs = segments.filter((s) => s.type === 'content');
    if (contentSegs.length <= 1) {
      for (const s of contentSegs) {
        if (s.trimStart === undefined && s.trimEnd === undefined) {
          s.partLabel = undefined;
        }
      }
      return;
    }
    contentSegs.forEach((s, idx) => {
      s.partLabel = `Part ${idx + 1}`;
    });
  }

  function getSelectedProfile(): 'mono_speech' | 'stereo_music' {
    const checked = document.querySelector(
      'input[name="encoding-profile"]:checked'
    ) as HTMLInputElement | null;
    return checked?.value === 'stereo_music' ? 'stereo_music' : 'mono_speech';
  }

  function getSelectedBitrateKbps(): number {
    return Number(bitrateSelect.value) || (getSelectedProfile() === 'mono_speech' ? 96 : 160);
  }

  function getEffectiveCoverArtPath(): string | undefined {
    if (coverMode === 'none') return undefined;
    if (coverMode === 'override' && episodeCoverOverridePath) return episodeCoverOverridePath;
    if (config.defaultCoverArtPath) return config.defaultCoverArtPath;
    return undefined;
  }

  function populateBitrateOptions(
    profileId: 'mono_speech' | 'stereo_music',
    preferredRate?: number
  ) {
    bitrateSelect.innerHTML = '';
    if (profileId === 'mono_speech') {
      const rates = [96, 112, 128];
      const target =
        preferredRate && rates.includes(preferredRate)
          ? preferredRate
          : config.lastMonoBitrateKbps || 96;
      for (const r of rates) {
        const opt = document.createElement('option');
        opt.value = String(r);
        opt.textContent = r === 96 ? `${r} kbps CBR (Default — Speech)` : `${r} kbps CBR`;
        if (r === target) opt.selected = true;
        bitrateSelect.appendChild(opt);
      }
    } else {
      const rates = [128, 160, 192];
      const target =
        preferredRate && rates.includes(preferredRate)
          ? preferredRate
          : config.lastStereoBitrateKbps || 160;
      for (const r of rates) {
        const opt = document.createElement('option');
        opt.value = String(r);
        opt.textContent = r === 160 ? `${r} kbps CBR (Default — Stereo/Music)` : `${r} kbps CBR`;
        if (r === target) opt.selected = true;
        bitrateSelect.appendChild(opt);
      }
    }
  }

  async function refreshCoverArtDisplay() {
    activeCoverWarning = '';
    const effectivePath = getEffectiveCoverArtPath();
    if (!effectivePath) {
      coverThumbEl.innerHTML = '<span>No Art</span>';
      coverFilenameEl.textContent =
        coverMode === 'none' ? 'Cover art disabled for this episode' : 'No cover art configured';
      coverStatusEl.textContent = 'Will encode with ID3v2.3 text tags only';
      await updateEstimatesAndValidation();
      return;
    }

    const res = await api.probeCover(effectivePath);
    if (res.valid && res.dataUrl) {
      coverThumbEl.innerHTML = `<img src="${res.dataUrl}" alt="Episode Cover Art" />`;
      coverFilenameEl.textContent = res.fileName;
      coverStatusEl.textContent =
        coverMode === 'override'
          ? `Per-episode override (${res.codecName?.toUpperCase()})`
          : `Show default cover (${res.codecName?.toUpperCase()})`;
    } else {
      coverThumbEl.innerHTML = '<span>&#x26A0;&#xFE0E;</span>';
      coverFilenameEl.textContent = res.fileName || effectivePath;
      coverStatusEl.textContent = 'Corrupt/unreadable image — will encode with text tags only';
      activeCoverWarning =
        res.error ||
        `Cover image "${res.fileName}" cannot be read as JPG/PNG; build will proceed with text tags only.`;
    }
    await updateEstimatesAndValidation();
  }

  async function probeSegmentAtIndex(index: number) {
    const seg = segments[index];
    if (!seg) return;
    if (!seg.filePath) {
      seg.probe = undefined;
      renderTimeline();
      await updateEstimatesAndValidation();
      return;
    }
    const probe = (await api.probeAudio(seg.filePath)) as AudioProbeInfo;
    seg.probe = probe;
    renderTimeline();
    await updateEstimatesAndValidation();
  }

  async function assignSegmentFile(
    type: 'intro' | 'content' | 'outro',
    filePath: string
  ): Promise<boolean> {
    const prevBtnText = btnPickContent.textContent;
    if (type === 'content') {
      btnPickContent.disabled = true;
      btnPickContent.textContent = '◷ Loading Audio...';
    }
    let probe: AudioProbeInfo;
    try {
      probe = (await api.probeAudio(filePath)) as AudioProbeInfo;
    } finally {
      if (type === 'content') {
        btnPickContent.disabled = false;
        btnPickContent.textContent = prevBtnText || '+ Choose Episode Content';
      }
    }
    if (!probe.valid) {
      importBannerErrors = [probe.error || `Rejected "${probe.fileName}": Invalid audio file.`];
      renderTimeline();
      await updateEstimatesAndValidation();
      return false;
    }
    importBannerErrors = [];

    if (type === 'content') {
      // Replace all existing content parts with this fresh full content segment
      const firstContentIdx = segments.findIndex((s) => s.type === 'content');
      const newContentSeg: UiTimelineSegment = {
        id: `seg-content-${Date.now()}`,
        type: 'content',
        filePath,
        probe,
      };
      if (firstContentIdx !== -1) {
        segments = segments.filter((s, idx) => s.type !== 'content' || idx === firstContentIdx);
        const updatedIdx = segments.findIndex((s) => s.type === 'content');
        segments[updatedIdx] = newContentSeg;
      } else {
        segments.splice(1, 0, newContentSeg);
      }
    } else {
      const target = segments.find((s) => s.type === type);
      if (target) {
        target.filePath = filePath;
        target.probe = probe;
      }
    }

    renumberContentParts();
    renderTimeline();
    await refreshAutoChaptersIfNeeded();
    await updateEstimatesAndValidation();
    return true;
  }

  async function refreshAutoChaptersIfNeeded() {
    if (chapters.length > 0 && chapters.every((c) => c.id.startsWith('ch-auto-'))) {
      chapters = (await api.generateTimelineChapters(segments, config.crossfadeMs || 30)) || [];
      renderChaptersList();
    }
  }

  async function insertAdSegment(filePath: string, insertAtIndex?: number): Promise<boolean> {
    const probe = (await api.probeAudio(filePath)) as AudioProbeInfo;
    if (!probe.valid) {
      importBannerErrors = [probe.error || `Rejected "${probe.fileName}": Invalid audio file.`];
      renderTimeline();
      await updateEstimatesAndValidation();
      return false;
    }
    importBannerErrors = [];
    const newAd: UiTimelineSegment = {
      id: `seg-ad-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'ad',
      filePath,
      probe,
    };

    const minIdx = 1;
    const maxIdx = segments.length - 1;
    const targetIdx =
      insertAtIndex !== undefined
        ? Math.max(minIdx, Math.min(maxIdx, insertAtIndex))
        : maxIdx;

    segments.splice(targetIdx, 0, newAd);
    renderTimeline();
    await refreshAutoChaptersIfNeeded();
    await updateEstimatesAndValidation();
    return true;
  }

  function calculateEffectiveDuration(): number {
    const valid = segments.filter(
      (s) => s.probe?.valid && getSegmentEffectiveDuration(s) > 0
    );
    if (valid.length === 0) return 0;
    const crossfadeSec = (config.crossfadeMs || 30) / 1000;
    let total = getSegmentEffectiveDuration(valid[0]);
    for (let i = 1; i < valid.length; i++) {
      const d = getSegmentEffectiveDuration(valid[i]);
      if (total < crossfadeSec * 2 || d < crossfadeSec * 2) {
        total += d;
      } else {
        total = total + d - crossfadeSec;
      }
    }
    return Math.max(0, total);
  }

  async function updateEstimatesAndValidation() {
    const alerts: { level: 'error' | 'warn'; text: string }[] = [];

    for (const errText of importBannerErrors) {
      alerts.push({ level: 'error', text: errText });
    }

    let allRequiredValid = true;
    const crossfadeMs = config.crossfadeMs || 30;

    for (const seg of segments) {
      const label = seg.partLabel
        ? `${seg.type.toUpperCase()} (${seg.partLabel})`
        : seg.type.toUpperCase();
      if (!seg.filePath) {
        if (seg.type === 'intro' || seg.type === 'content' || seg.type === 'outro') {
          allRequiredValid = false;
        }
        continue;
      }
      if (!seg.probe || !seg.probe.exists) {
        allRequiredValid = false;
        alerts.push({
          level: 'error',
          text: `file not found: ${seg.probe?.fileName || seg.filePath} (${label})`,
        });
        continue;
      }
      if (!seg.probe.valid) {
        allRequiredValid = false;
        alerts.push({
          level: 'error',
          text: seg.probe.error || `${label} segment is invalid.`,
        });
        continue;
      }
      const effDur = getSegmentEffectiveDuration(seg);
      if (seg.probe.isSilent) {
        if (seg.type === 'content') {
          allRequiredValid = false;
          alerts.push({
            level: 'error',
            text: `Content segment "${seg.probe.fileName}" is silent or below -70 LUFS (${seg.probe.integratedLufs.toFixed(1)} LUFS). Build is blocked.`,
          });
        } else {
          alerts.push({
            level: 'warn',
            text: `${label} segment "${seg.probe.fileName}" is silent or below -70 LUFS.`,
          });
        }
      }
      if (seg.probe.isHotPeak) {
        alerts.push({
          level: 'warn',
          text: `${label} "${seg.probe.fileName}" has input true peak at ${seg.probe.truePeakDbtp.toFixed(2)} dBTP; loudnorm will pull it down.`,
        });
      }
      if (effDur < (crossfadeMs / 1000) * 2) {
        alerts.push({
          level: 'warn',
          text: `${label} "${seg.probe.fileName}" (${(effDur * 1000).toFixed(0)} ms) is shorter than ${crossfadeMs * 2} ms; plain concat fallback will be used.`,
        });
      }
    }

    if (activeCoverWarning) {
      alerts.push({ level: 'warn', text: activeCoverWarning });
    }

    timelineAlertsEl.innerHTML = alerts
      .map(
        (a) =>
          `<div class="alert-item ${a.level === 'error' ? 'alert-error' : 'alert-warn'}">${
            a.level === 'error' ? '⊘ ' : '\u26A0\uFE0E '
          }${escapeHtml(a.text)}</div>`
      )
      .join('');

    const totalDur = calculateEffectiveDuration();
    estDurationEl.textContent = formatDuration(totalDur);

    // Update Chapter Slider max to match total duration
    const maxSlider = Math.max(10, Math.ceil(totalDur));
    chapterSlider.max = String(maxSlider);
    if (Number(chapterSlider.value) > maxSlider) {
      chapterSlider.value = '0';
    }
    syncSliderValue(chapterSlider, formatMmSs(Number(chapterSlider.value)));

    const bitrate = getSelectedBitrateKbps();
    const coverPath = getEffectiveCoverArtPath();
    if (totalDur > 0) {
      const estBytes = await api.estimateSize(totalDur, bitrate, coverPath);
      estSizeEl.textContent = `~${formatBytes(estBytes)}`;
    } else {
      estSizeEl.textContent = '—';
    }

    btnBuild.disabled = isBuilding || !allRequiredValid;
  }

  function renderTimeline() {
    timelineListEl.innerHTML = '';
    renumberContentParts();

    segments.forEach((seg, idx) => {
      const isPinned = seg.type === 'intro' || seg.type === 'outro';
      const row = document.createElement('div');
      row.className = 'timeline-row';
      row.dataset.index = String(idx);

      const effDur = getSegmentEffectiveDuration(seg);
      const hasError =
        Boolean(seg.filePath) &&
        (!seg.probe || !seg.probe.valid || (seg.type === 'content' && seg.probe.isSilent));
      const hasWarn =
        Boolean(seg.probe?.valid) &&
        (seg.probe!.isSilent || seg.probe!.isHotPeak || effDur < 0.06);

      if (hasError) row.classList.add('row-invalid');
      else if (hasWarn) row.classList.add('row-warning');

      if (!isPinned && !isBuilding) {
        row.setAttribute('draggable', 'true');
      }

      const p = seg.probe;
      const isPlayingThis = Boolean(
        seg.filePath && currentlyPreviewingSegId === seg.id && !audioPlayerEl.paused
      );

      const isSplitPart =
        seg.type === 'content' && (seg.trimStart !== undefined || seg.trimEnd !== undefined);

      // Check if there is a subsequent content part from the same source file we can merge with
      const canMergeNext =
        isSplitPart &&
        segments
          .slice(idx + 1)
          .some((other) => other.type === 'content' && other.filePath === seg.filePath);

      let specsHtml = '';
      if (!seg.filePath) {
        specsHtml = `<span class="spec-chip">${
          isPinned ? 'Configure in \u2699\uFE0E Show Settings' : 'Drop audio file here or click Choose'
        }</span>`;
      } else if (p && p.valid) {
        const chText =
          p.channels === 1 ? 'Mono (1 ch)' : p.channels === 2 ? 'Stereo (2 ch)' : `${p.channels} ch`;
        const srText = `${(p.sampleRate / 1000).toFixed(1)} kHz`;
        const lufsText = p.isSilent ? 'Silent (<-70 LUFS)' : `${p.integratedLufs.toFixed(1)} LUFS`;
        const tpText = `${p.truePeakDbtp.toFixed(1)} dBTP`;
        const rangeChip = isSplitPart
          ? `<span class="spec-chip split-chip">\u2702\uFE0E ${seg.partLabel || 'Split'}: ${formatMmSs(
              seg.trimStart ?? 0
            )} – ${formatMmSs(seg.trimEnd ?? p.duration)}</span>`
          : '';
        specsHtml = `
          ${rangeChip}
          <span class="spec-chip">◷ ${formatDuration(effDur)}</span>
          <span class="spec-chip">◈ ${chText}</span>
          <span class="spec-chip">${srText}</span>
          <span class="spec-chip">${escapeHtml(p.codecName.toUpperCase())}</span>
          <span class="spec-chip">In: ${lufsText} / ${tpText}</span>
        `;
      } else if (p && !p.valid) {
        specsHtml = `<span class="spec-chip">Invalid or Missing Audio File</span>`;
      }

      let inlineWarnHtml = '';
      if (seg.filePath && p && !p.valid) {
        inlineWarnHtml = `<div class="row-inline-warning">⊘ ${escapeHtml(
          p.error || 'File missing or unreadable'
        )}</div>`;
      } else if (p?.valid && p.isSilent) {
        inlineWarnHtml = `<div class="row-inline-warning ${
          seg.type === 'content' ? '' : 'warn-amber'
        }">${
          seg.type === 'content'
            ? '⊘ Silent Content segment (< -70 LUFS) — build is blocked until replaced.'
            : '\u26A0\uFE0E Segment measures below -70 LUFS (digital silence).'
        }</div>`;
      } else if (p?.valid && p.isHotPeak) {
        inlineWarnHtml = `<div class="row-inline-warning warn-amber">\u26A0\uFE0E Hot input true peak (${p.truePeakDbtp.toFixed(
          2
        )} dBTP) — loudnorm will pull it down.</div>`;
      }

      const rawName = seg.filePath
        ? p?.fileName || seg.filePath.split(/[\\/]/).pop() || seg.filePath
        : isPinned
        ? `No ${seg.type} file set (Pinned)`
        : `No ${seg.type} file selected`;

      const displayFileName =
        seg.partLabel && seg.filePath ? `${seg.partLabel} — ${rawName}` : rawName;

      const badgeLabel = seg.partLabel ? `${seg.type} · ${seg.partLabel}` : seg.type;

      row.innerHTML = `
        <div class="row-main">
          <div class="row-left">
            ${
              isPinned
                ? `<span class="pin-icon" title="Pinned segment — always ${
                    seg.type === 'intro' ? 'first' : 'last'
                  }">⌖</span>`
                : `<span class="drag-handle" title="Drag up or down to reorder">⋮⋮</span>`
            }
            <span class="seg-badge ${seg.type}">${escapeHtml(badgeLabel)}</span>
            <div class="seg-file-info">
              <div class="seg-filename ${seg.filePath ? '' : 'empty'}" title="${escapeHtml(
        seg.filePath || displayFileName
      )}">
                ${escapeHtml(displayFileName)}
              </div>
              <div class="seg-specs">${specsHtml}</div>
            </div>
          </div>
          <div class="row-actions">
            ${
              seg.filePath && p?.valid
                ? `<button type="button" class="btn btn-outline btn-xs btn-row-preview" data-index="${idx}">
                    ${isPlayingThis ? '❚❚ Pause' : '▸ Preview'}
                  </button>`
                : ''
            }
            ${
              seg.type === 'content' && seg.filePath && p?.valid && effDur >= 1.0
                ? `<button type="button" class="btn btn-secondary btn-xs btn-row-split" data-index="${idx}" title="Split this content segment at a timestamp to insert a midroll ad">
                    \u2702\uFE0E Split for Midroll
                  </button>`
                : ''
            }
            ${
              canMergeNext
                ? `<button type="button" class="btn btn-ghost btn-xs btn-row-merge" data-index="${idx}" title="Merge split content parts back into one">
                    ⊶ Merge
                  </button>`
                : ''
            }
            ${
              isPinned
                ? `<button type="button" class="btn btn-ghost btn-xs btn-row-settings" data-type="${seg.type}">
                    Replace in Settings
                  </button>`
                : `<button type="button" class="btn btn-outline btn-xs btn-row-pick" data-index="${idx}">
                    ${seg.filePath ? 'Replace' : 'Choose File'}
                  </button>
                  <button type="button" class="btn btn-ghost btn-xs btn-row-remove" data-index="${idx}" title="Remove segment">
                    ✕
                  </button>`
            }
          </div>
        </div>
        ${inlineWarnHtml}
      `;

      // Drag-and-drop handlers on each row
      row.addEventListener('dragstart', (e) => {
        if (isPinned || isBuilding) {
          e.preventDefault();
          return;
        }
        draggedSegmentIndex = idx;
        row.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(idx));
        }
      });

      row.addEventListener('dragend', () => {
        draggedSegmentIndex = null;
        row.classList.remove('dragging');
        document
          .querySelectorAll('.timeline-row')
          .forEach((el) =>
            el.classList.remove('drop-target-above', 'drop-target-below', 'drop-target-slot')
          );
      });

      row.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (isBuilding) return;

        row.classList.remove('drop-target-above', 'drop-target-below', 'drop-target-slot');

        if (draggedSegmentIndex !== null) {
          if (idx === 0) {
            row.classList.add('drop-target-below');
          } else if (idx === segments.length - 1) {
            row.classList.add('drop-target-above');
          } else {
            const rect = row.getBoundingClientRect();
            const midY = rect.top + rect.height / 2;
            if (e.clientY < midY) {
              row.classList.add('drop-target-above');
            } else {
              row.classList.add('drop-target-below');
            }
          }
        } else {
          row.classList.add('drop-target-slot');
        }
      });

      row.addEventListener('dragleave', () => {
        row.classList.remove('drop-target-above', 'drop-target-below', 'drop-target-slot');
      });

      row.addEventListener('drop', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        row.classList.remove('drop-target-above', 'drop-target-below', 'drop-target-slot');
        timelineDropzone.classList.remove('drop-active');
        if (isBuilding) return;

        if (draggedSegmentIndex !== null) {
          const fromIdx = draggedSegmentIndex;
          draggedSegmentIndex = null;
          if (fromIdx <= 0 || fromIdx >= segments.length - 1) return;

          let targetIdx = idx;
          if (idx === 0) {
            targetIdx = 1;
          } else if (idx === segments.length - 1) {
            targetIdx = segments.length - 2;
          } else {
            const rect = row.getBoundingClientRect();
            const midY = rect.top + rect.height / 2;
            targetIdx = e.clientY < midY ? idx : idx + 1;
          }

          const [moved] = segments.splice(fromIdx, 1);
          const clampedIdx = Math.max(
            1,
            Math.min(segments.length - 1, targetIdx > fromIdx ? targetIdx - 1 : targetIdx)
          );
          segments.splice(clampedIdx, 0, moved);
          renderTimeline();
          await updateEstimatesAndValidation();
          return;
        }

        const files = Array.from(e.dataTransfer?.files || []);
        if (files.length === 0) return;
        const droppedPaths = files.map((f) => api.getPathForFile(f)).filter(Boolean);
        if (droppedPaths.length === 0) return;

        if (seg.type === 'content' && !seg.filePath) {
          await assignSegmentFile('content', droppedPaths[0]);
          for (let i = 1; i < droppedPaths.length; i++) {
            await insertAdSegment(droppedPaths[i], idx + i);
          }
        } else if (seg.type === 'content' && seg.filePath) {
          // Dropping an audio file onto an existing Content part inserts it as an Ad right after this part!
          for (let i = 0; i < droppedPaths.length; i++) {
            await insertAdSegment(droppedPaths[i], idx + 1 + i);
          }
        } else if (seg.type === 'ad') {
          const probe = (await api.probeAudio(droppedPaths[0])) as AudioProbeInfo;
          if (!probe.valid) {
            importBannerErrors = [probe.error || 'Rejected invalid file.'];
          } else {
            importBannerErrors = [];
            seg.filePath = droppedPaths[0];
            seg.probe = probe;
          }
          renderTimeline();
          await updateEstimatesAndValidation();
        } else if (seg.type === 'intro') {
          const contentSeg = segments.find((s) => s.type === 'content');
          if (contentSeg && !contentSeg.filePath) {
            await assignSegmentFile('content', droppedPaths[0]);
          } else {
            await insertAdSegment(droppedPaths[0], 1);
          }
        } else if (seg.type === 'outro') {
          await insertAdSegment(droppedPaths[0], segments.length - 1);
        }
      });

      timelineListEl.appendChild(row);
    });

    // Wire row buttons
    timelineListEl.querySelectorAll('.btn-row-preview').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number((btn as HTMLElement).dataset.index);
        const seg = segments[idx];
        if (seg?.filePath) {
          togglePreview(seg);
        }
      });
    });

    timelineListEl.querySelectorAll('.btn-row-split').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number((btn as HTMLElement).dataset.index);
        openContentSplitterModal(idx);
      });
    });

    timelineListEl.querySelectorAll('.btn-row-merge').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number((btn as HTMLElement).dataset.index);
        const seg = segments[idx];
        if (!seg || seg.type !== 'content') return;
        // Find next content segment with same filePath
        const nextContentIdx = segments.findIndex(
          (other, oIdx) => oIdx > idx && other.type === 'content' && other.filePath === seg.filePath
        );
        if (nextContentIdx !== -1) {
          const nextSeg = segments[nextContentIdx];
          seg.trimEnd = nextSeg.trimEnd;
          if ((seg.trimStart ?? 0) <= 0.01 && (seg.trimEnd === undefined || seg.trimEnd >= (seg.probe?.duration ?? 0) - 0.01)) {
            seg.trimStart = undefined;
            seg.trimEnd = undefined;
            seg.partLabel = undefined;
          }
          segments.splice(nextContentIdx, 1);
          renumberContentParts();
          renderTimeline();
          await updateEstimatesAndValidation();
        }
      });
    });

    timelineListEl.querySelectorAll('.btn-row-settings').forEach((btn) => {
      btn.addEventListener('click', () => {
        openSettingsModal();
      });
    });

    timelineListEl.querySelectorAll('.btn-row-pick').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number((btn as HTMLElement).dataset.index);
        const seg = segments[idx];
        if (!seg) return;
        const paths: string[] = await api.pickAudioFile({
          title: seg.type === 'content' ? 'Select Episode Content Audio' : 'Select Ad Audio',
          defaultPath: seg.type === 'ad' ? config.defaultAdFolder : undefined,
        });
        if (paths.length > 0) {
          const probe = (await api.probeAudio(paths[0])) as AudioProbeInfo;
          if (!probe.valid) {
            importBannerErrors = [probe.error || 'Invalid audio file.'];
          } else {
            importBannerErrors = [];
            seg.filePath = paths[0];
            seg.probe = probe;
            seg.trimStart = undefined;
            seg.trimEnd = undefined;
          }
          renderTimeline();
          await updateEstimatesAndValidation();
        }
      });
    });

    timelineListEl.querySelectorAll('.btn-row-remove').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number((btn as HTMLElement).dataset.index);
        const seg = segments[idx];
        if (!seg) return;
        if (seg.type === 'content') {
          const contentCount = segments.filter((s) => s.type === 'content').length;
          if (contentCount > 1) {
            segments.splice(idx, 1);
          } else {
            seg.filePath = '';
            seg.probe = undefined;
            seg.trimStart = undefined;
            seg.trimEnd = undefined;
            seg.partLabel = undefined;
          }
        } else if (seg.type === 'ad') {
          segments.splice(idx, 1);
        }
        renumberContentParts();
        renderTimeline();
        await updateEstimatesAndValidation();
      });
    });
  }

  // Content Splitter Modal Logic
  function openContentSplitterModal(segIndex: number) {
    const seg = segments[segIndex];
    if (!seg || seg.type !== 'content' || !seg.probe?.valid) return;

    activeSplitterIndex = segIndex;
    const startSec = seg.trimStart ?? 0;
    const endSec = seg.trimEnd ?? seg.probe.duration;
    const midSec = Number(((startSec + endSec) / 2).toFixed(2));

    splitterFilenameEl.textContent = seg.partLabel
      ? `${seg.partLabel} — ${seg.probe.fileName}`
      : seg.probe.fileName;
    splitterRangeBadge.textContent = `${formatMmSs(startSec, true)} – ${formatMmSs(endSec, true)}`;

    splitterSlider.min = String(Number((startSec + 0.1).toFixed(2)));
    splitterSlider.max = String(Number(Math.max(startSec + 0.2, endSec - 0.1).toFixed(2)));
    splitterSlider.step = '0.05';
    splitterSlider.value = String(midSec);
    splitterMidrollPathInput.value = '';

    splitterAudioPlayer.src = toFileUrl(seg.filePath);
    splitterAudioPlayer.currentTime = startSec;

    updateSplitterPreviewReadout();
    if (!splitterDialog.open) {
      splitterDialog.showModal();
    }
  }

  function updateSplitterPreviewReadout() {
    if (activeSplitterIndex === null) return;
    const seg = segments[activeSplitterIndex];
    if (!seg || !seg.probe) return;

    const startSec = seg.trimStart ?? 0;
    const endSec = seg.trimEnd ?? seg.probe.duration;
    const splitSec = Math.max(
      startSec + 0.05,
      Math.min(endSec - 0.05, parseFloat(splitterSlider.value) || (startSec + endSec) / 2)
    );

    const formatted = formatMmSs(splitSec, true);
    splitterReadout.textContent = formatted;
    syncSliderValue(splitterSlider, formatted);

    const dur1 = Math.max(0, splitSec - startSec);
    const dur2 = Math.max(0, endSec - splitSec);
    splitterPart1Info.textContent = `${formatMmSs(startSec, true)} → ${formatted} (${formatDuration(
      dur1
    )})`;
    splitterPart2Info.textContent = `${formatted} → ${formatMmSs(endSec, true)} (${formatDuration(
      dur2
    )})`;
  }

  splitterSlider.addEventListener('input', () => {
    updateSplitterPreviewReadout();
  });

  btnSplitterUsePlayhead.addEventListener('click', () => {
    if (activeSplitterIndex === null) return;
    const seg = segments[activeSplitterIndex];
    if (!seg || !seg.probe) return;
    const startSec = seg.trimStart ?? 0;
    const endSec = seg.trimEnd ?? seg.probe.duration;
    const cur = splitterAudioPlayer.currentTime;
    const clamped = Math.max(startSec + 0.1, Math.min(endSec - 0.1, cur));
    splitterSlider.value = String(clamped.toFixed(2));
    updateSplitterPreviewReadout();
  });

  btnSplitterPickAd.addEventListener('click', async () => {
    const paths: string[] = await api.pickAudioFile({
      title: 'Select Midroll Ad Audio to Insert Between Split Parts',
      defaultPath: config.defaultAdFolder || undefined,
    });
    if (paths.length > 0) {
      splitterMidrollPathInput.value = paths[0];
    }
  });

  btnSplitterClearAd.addEventListener('click', () => {
    splitterMidrollPathInput.value = '';
  });

  btnConfirmSplit.addEventListener('click', async () => {
    if (activeSplitterIndex === null) return;
    const idx = activeSplitterIndex;
    const seg = segments[idx];
    if (!seg || !seg.probe) return;

    const startSec = seg.trimStart ?? 0;
    const endSec = seg.trimEnd ?? seg.probe.duration;
    const splitSec = Math.max(
      startSec + 0.05,
      Math.min(endSec - 0.05, parseFloat(splitterSlider.value) || (startSec + endSec) / 2)
    );

    splitterAudioPlayer.pause();

    const part1: UiTimelineSegment = {
      id: `seg-content-${Date.now()}-a`,
      type: 'content',
      filePath: seg.filePath,
      probe: seg.probe,
      trimStart: Number(startSec.toFixed(3)),
      trimEnd: Number(splitSec.toFixed(3)),
    };

    const part2: UiTimelineSegment = {
      id: `seg-content-${Date.now()}-b`,
      type: 'content',
      filePath: seg.filePath,
      probe: seg.probe,
      trimStart: Number(splitSec.toFixed(3)),
      trimEnd: Number(endSec.toFixed(3)),
    };

    const midrollPath = splitterMidrollPathInput.value.trim();
    const replacements: UiTimelineSegment[] = [part1];

    if (midrollPath) {
      const adProbe = (await api.probeAudio(midrollPath)) as AudioProbeInfo;
      if (adProbe.valid) {
        replacements.push({
          id: `seg-ad-${Date.now()}-mid`,
          type: 'ad',
          filePath: midrollPath,
          probe: adProbe,
        });
      } else {
        importBannerErrors = [adProbe.error || 'Rejected invalid midroll ad file.'];
      }
    }

    replacements.push(part2);
    segments.splice(idx, 1, ...replacements);
    activeSplitterIndex = null;
    if (splitterDialog.open) splitterDialog.close();

    renumberContentParts();
    renderTimeline();
    await updateEstimatesAndValidation();
  });

  splitterDialog.addEventListener('close', () => {
    splitterAudioPlayer.pause();
  });

  // Chapter Markers Logic
  function renderChaptersList() {
    chapters.sort((a, b) => a.startTimeSec - b.startTimeSec);
    chaptersCountBadge.textContent = `${chapters.length} ${
      chapters.length === 1 ? 'chapter' : 'chapters'
    }`;

    if (chapters.length === 0) {
      chaptersListEl.innerHTML = `<div style="font-size:0.74rem; color:var(--text-muted); padding:4px 2px;">No chapters added yet. Click <strong>✦ Auto-Generate from Timeline</strong> or drop a custom chapter above.</div>`;
      return;
    }

    chaptersListEl.innerHTML = '';
    chapters.forEach((ch, idx) => {
      const item = document.createElement('div');
      item.className = 'chapter-item';
      item.innerHTML = `
        <input type="text" class="ch-edit-time" data-idx="${idx}" value="${escapeHtml(
        formatMmSs(ch.startTimeSec)
      )}" title="Start time (MM:SS)" />
        <input type="text" class="ch-edit-title" data-idx="${idx}" value="${escapeHtml(
        ch.title
      )}" placeholder="Chapter title" />
        <input type="text" class="ch-edit-url" data-idx="${idx}" value="${escapeHtml(
        ch.url || ''
      )}" placeholder="Optional URL" />
        <button type="button" class="btn btn-ghost btn-xs btn-ch-remove" data-idx="${idx}" title="Remove chapter">✕</button>
      `;
      chaptersListEl.appendChild(item);
    });

    chaptersListEl.querySelectorAll('.ch-edit-time').forEach((inp) => {
      inp.addEventListener('change', () => {
        const idx = Number((inp as HTMLElement).dataset.idx);
        const ch = chapters[idx];
        if (!ch) return;
        ch.startTimeSec = Math.max(0, parseMmSs((inp as HTMLInputElement).value));
        renderChaptersList();
      });
    });

    chaptersListEl.querySelectorAll('.ch-edit-title').forEach((inp) => {
      inp.addEventListener('input', () => {
        const idx = Number((inp as HTMLElement).dataset.idx);
        const ch = chapters[idx];
        if (ch) ch.title = (inp as HTMLInputElement).value;
      });
    });

    chaptersListEl.querySelectorAll('.ch-edit-url').forEach((inp) => {
      inp.addEventListener('input', () => {
        const idx = Number((inp as HTMLElement).dataset.idx);
        const ch = chapters[idx];
        if (ch) ch.url = (inp as HTMLInputElement).value.trim() || undefined;
      });
    });

    chaptersListEl.querySelectorAll('.btn-ch-remove').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number((btn as HTMLElement).dataset.idx);
        chapters.splice(idx, 1);
        renderChaptersList();
      });
    });
  }

  chapterSlider.addEventListener('input', () => {
    const sec = Number(chapterSlider.value) || 0;
    const formatted = formatMmSs(sec);
    chapterSliderReadout.textContent = formatted;
    newChapterTimeInput.value = formatted;
    syncSliderValue(chapterSlider, formatted);
  });

  btnAddChapter.addEventListener('click', () => {
    const startSec = parseMmSs(newChapterTimeInput.value || chapterSliderReadout.textContent || '0:00');
    const title = newChapterTitleInput.value.trim() || `Chapter ${chapters.length + 1}`;
    const url = newChapterUrlInput.value.trim() || undefined;
    chapters.push({
      id: `ch-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      startTimeSec: Math.max(0, startSec),
      title,
      url,
    });
    newChapterTitleInput.value = '';
    newChapterUrlInput.value = '';
    renderChaptersList();
  });

  btnAutoChapters.addEventListener('click', async () => {
    const generated = await api.generateTimelineChapters(segments, config.crossfadeMs || 30);
    chapters = generated || [];
    renderChaptersList();
  });

  btnClearChapters.addEventListener('click', () => {
    chapters = [];
    renderChaptersList();
  });

  // Segment Preview Player (supports split segment start/end bounds)
  function togglePreview(seg: UiTimelineSegment) {
    if (currentlyPreviewingSegId === seg.id && !audioPlayerEl.paused) {
      audioPlayerEl.pause();
      renderTimeline();
      return;
    }
    currentlyPreviewingSegId = seg.id;
    currentPreviewEndSec = seg.trimEnd;
    const label = seg.partLabel
      ? `${seg.partLabel} — ${seg.probe?.fileName || seg.filePath}`
      : seg.probe?.fileName || seg.filePath;
    previewFilenameEl.textContent = label;
    previewBarEl.classList.remove('hidden');
    audioPlayerEl.src = toFileUrl(seg.filePath);
    audioPlayerEl.currentTime = seg.trimStart ?? 0;
    audioPlayerEl.play().catch(() => {});
    renderTimeline();
  }

  audioPlayerEl.addEventListener('timeupdate', () => {
    if (
      currentPreviewEndSec !== undefined &&
      audioPlayerEl.currentTime >= currentPreviewEndSec
    ) {
      audioPlayerEl.pause();
    }
  });
  audioPlayerEl.addEventListener('play', () => renderTimeline());
  audioPlayerEl.addEventListener('pause', () => renderTimeline());
  audioPlayerEl.addEventListener('ended', () => renderTimeline());

  btnStopPreview.addEventListener('click', () => {
    audioPlayerEl.pause();
    audioPlayerEl.removeAttribute('src');
    currentlyPreviewingSegId = '';
    currentPreviewEndSec = undefined;
    previewBarEl.classList.add('hidden');
    renderTimeline();
  });

  // Dropzone container drag & drop
  timelineDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (draggedSegmentIndex === null && !isBuilding) {
      timelineDropzone.classList.add('drop-active');
    }
  });

  timelineDropzone.addEventListener('dragleave', (e) => {
    if (e.target === timelineDropzone) {
      timelineDropzone.classList.remove('drop-active');
    }
  });

  timelineDropzone.addEventListener('drop', async (e) => {
    e.preventDefault();
    timelineDropzone.classList.remove('drop-active');
    if (isBuilding || draggedSegmentIndex !== null) return;

    const files = Array.from(e.dataTransfer?.files || []);
    const droppedPaths = files.map((f) => api.getPathForFile(f)).filter(Boolean);
    if (droppedPaths.length === 0) return;

    const contentSeg = segments.find((s) => s.type === 'content');
    let startIdx = 0;
    if (contentSeg && !contentSeg.filePath) {
      await assignSegmentFile('content', droppedPaths[0]);
      startIdx = 1;
    }
    for (let i = startIdx; i < droppedPaths.length; i++) {
      await insertAdSegment(droppedPaths[i]);
    }
  });

  // Toolbar buttons
  btnPickContent.addEventListener('click', async () => {
    const paths: string[] = await api.pickAudioFile({
      title: 'Select Main Episode Content Recording',
    });
    if (paths.length > 0) {
      await assignSegmentFile('content', paths[0]);
    }
  });

  btnAddAd.addEventListener('click', async () => {
    const paths: string[] = await api.pickAudioFile({
      title: 'Select Ad Break Audio File(s)',
      defaultPath: config.defaultAdFolder || undefined,
      multiSelections: true,
    });
    for (const p of paths) {
      await insertAdSegment(p);
    }
  });

  // Silence Trimming & Whisper Toggles
  chkSilenceTrim.addEventListener('change', async () => {
    silenceSettingsBox.classList.toggle('hidden', !chkSilenceTrim.checked);
    config = await api.saveConfig({ silenceTrimEnabled: chkSilenceTrim.checked });
  });

  silenceThresholdInput.addEventListener('change', async () => {
    config = await api.saveConfig({
      silenceThresholdDb: Number(silenceThresholdInput.value) || -45,
    });
  });

  silenceMinDurInput.addEventListener('change', async () => {
    config = await api.saveConfig({
      silenceMinDurationSec: Number(silenceMinDurInput.value) || 0.6,
    });
  });

  silenceKeepDurInput.addEventListener('change', async () => {
    config = await api.saveConfig({
      silenceKeepSec: Number(silenceKeepDurInput.value) || 0.2,
    });
  });

  chkTranscribe.addEventListener('change', async () => {
    config = await api.saveConfig({ transcribeEnabled: chkTranscribe.checked });
  });

  // Load Sample Fixtures Button
  btnLoadDemo.addEventListener('click', async () => {
    if (isBuilding) return;
    btnLoadDemo.disabled = true;
    btnLoadDemo.textContent = '◷ Generating Fixtures...';
    try {
      const demo = await api.generateDemoProject();
      config = await api.saveConfig({
        introPath: demo.introPath,
        outroPath: demo.outroPath,
        defaultCoverArtPath: demo.coverPath,
        defaultAdFolder: demo.outputFolder,
        lastOutputFolder: demo.outputFolder,
      });
      syncSettingsInputsFromConfig();

      segments = [
        { id: 'seg-intro', type: 'intro', filePath: demo.introPath },
        {
          id: 'seg-content-1',
          type: 'content',
          filePath: demo.contentPath,
          trimStart: 0,
          trimEnd: 2.25,
          partLabel: 'Part 1',
        },
        { id: 'seg-ad-demo', type: 'ad', filePath: demo.ad1Path },
        {
          id: 'seg-content-2',
          type: 'content',
          filePath: demo.contentPath,
          trimStart: 2.25,
          trimEnd: 4.5,
          partLabel: 'Part 2',
        },
        { id: 'seg-outro', type: 'outro', filePath: demo.outroPath },
      ];

      for (let i = 0; i < segments.length; i++) {
        await probeSegmentAtIndex(i);
      }

      chapters = await api.generateTimelineChapters(segments, config.crossfadeMs || 30);
      renderChaptersList();

      if (!titleInput.value.trim()) {
        titleInput.value = 'Ep 1 — Welcome to The Dreamtalker';
        syncAriaInvalid(titleInput);
        const sanitized = await api.sanitizeTitle(titleInput.value);
        outputFilenameInput.value = sanitized;
      }
      outputFolderDisplay.textContent = `Folder: ${config.lastOutputFolder}`;
      coverMode = 'default';
      await refreshCoverArtDisplay();
    } finally {
      btnLoadDemo.disabled = false;
      btnLoadDemo.textContent = '✦ Load Sample Fixtures';
    }
  });

  // Settings Modal Management
  function syncSettingsInputsFromConfig() {
    settingsShowNameInput.value = config.showName || '';
    settingsIntroInput.value = config.introPath || '';
    settingsOutroInput.value = config.outroPath || '';
    settingsAdFolderInput.value = config.defaultAdFolder || '';
    settingsCoverInput.value = config.defaultCoverArtPath || '';
    summaryShowNameEl.textContent = config.showName || 'Unassigned Show';
    outputFolderDisplay.textContent = `Folder: ${config.lastOutputFolder || '(Default)'}`;

    chkSilenceTrim.checked = Boolean(config.silenceTrimEnabled);
    silenceSettingsBox.classList.toggle('hidden', !chkSilenceTrim.checked);
    silenceThresholdInput.value = String(config.silenceThresholdDb ?? -45);
    silenceMinDurInput.value = String(config.silenceMinDurationSec ?? 0.6);
    silenceKeepDurInput.value = String(config.silenceKeepSec ?? 0.2);
    chkTranscribe.checked = config.transcribeEnabled !== false;
  }

  function openSettingsModal() {
    syncSettingsInputsFromConfig();
    if (!settingsDialog.open) {
      settingsDialog.showModal();
    }
  }

  document.getElementById('btn-open-settings')?.addEventListener('click', () => {
    syncSettingsInputsFromConfig();
  });

  btnSettingsPickIntro.addEventListener('click', async () => {
    const paths: string[] = await api.pickAudioFile({ title: 'Select Pinned Show Intro Audio' });
    if (paths.length > 0) {
      settingsIntroInput.value = paths[0];
    }
  });

  btnSettingsPickOutro.addEventListener('click', async () => {
    const paths: string[] = await api.pickAudioFile({ title: 'Select Pinned Show Outro Audio' });
    if (paths.length > 0) {
      settingsOutroInput.value = paths[0];
    }
  });

  btnSettingsPickAdFolder.addEventListener('click', async () => {
    const folder = await api.pickDirectory(settingsAdFolderInput.value || undefined);
    if (folder) {
      settingsAdFolderInput.value = folder;
    }
  });

  btnSettingsPickCover.addEventListener('click', async () => {
    const file = await api.pickCoverFile(settingsCoverInput.value || undefined);
    if (file) {
      settingsCoverInput.value = file;
    }
  });

  btnSettingsClearCover.addEventListener('click', () => {
    settingsCoverInput.value = '';
  });

  btnSaveSettings.addEventListener('click', async () => {
    const newIntro = settingsIntroInput.value.trim();
    const newOutro = settingsOutroInput.value.trim();

    if (newIntro) {
      const ok = await assignSegmentFile('intro', newIntro);
      if (!ok) return;
    } else {
      segments[0].filePath = '';
      segments[0].probe = undefined;
    }

    if (newOutro) {
      const ok = await assignSegmentFile('outro', newOutro);
      if (!ok) return;
    } else {
      segments[segments.length - 1].filePath = '';
      segments[segments.length - 1].probe = undefined;
    }

    config = await api.saveConfig({
      showName: settingsShowNameInput.value.trim() || 'Unassigned Show',
      introPath: newIntro,
      outroPath: newOutro,
      defaultAdFolder: settingsAdFolderInput.value.trim(),
      defaultCoverArtPath: settingsCoverInput.value.trim(),
    });

    syncSettingsInputsFromConfig();
    renderTimeline();
    await refreshCoverArtDisplay();
  });

  // Profile & Bitrate Changes
  document.querySelectorAll('input[name="encoding-profile"]').forEach((radio) => {
    radio.addEventListener('change', async () => {
      const profileId = getSelectedProfile();
      populateBitrateOptions(profileId);
      config = await api.saveConfig({ lastProfileId: profileId });
      await updateEstimatesAndValidation();
    });
  });

  bitrateSelect.addEventListener('change', async () => {
    const profileId = getSelectedProfile();
    const rate = getSelectedBitrateKbps();
    if (profileId === 'mono_speech') {
      config = await api.saveConfig({ lastMonoBitrateKbps: rate });
    } else {
      config = await api.saveConfig({ lastStereoBitrateKbps: rate });
    }
    await updateEstimatesAndValidation();
  });

  // Cover Art Override Controls
  btnPickEpisodeCover.addEventListener('click', async () => {
    const picked = await api.pickCoverFile(getEffectiveCoverArtPath());
    if (picked) {
      coverMode = 'override';
      episodeCoverOverridePath = picked;
      await refreshCoverArtDisplay();
    }
  });

  btnResetEpisodeCover.addEventListener('click', async () => {
    coverMode = 'default';
    episodeCoverOverridePath = '';
    await refreshCoverArtDisplay();
  });

  btnClearCover.addEventListener('click', async () => {
    coverMode = 'none';
    episodeCoverOverridePath = '';
    await refreshCoverArtDisplay();
  });

  // Title -> Default Output Filename Sync
  titleInput.addEventListener('input', async () => {
    if (!userEditedOutputFilename) {
      const sanitized = await api.sanitizeTitle(titleInput.value || 'episode');
      outputFilenameInput.value = sanitized;
    }
  });

  outputFilenameInput.addEventListener('input', () => {
    userEditedOutputFilename = outputFilenameInput.value.trim().length > 0;
  });

  btnBrowseOutput.addEventListener('click', async () => {
    const savedPath: string | null = await api.pickOutputSavePath(
      config.lastOutputFolder,
      outputFilenameInput.value || 'episode.mp3'
    );
    if (savedPath) {
      const parts = savedPath.split(/[\\/]/);
      const fname = parts.pop() || 'episode.mp3';
      const dir = parts.join('\\') || config.lastOutputFolder;
      outputFilenameInput.value = fname.endsWith('.mp3') ? fname : `${fname}.mp3`;
      userEditedOutputFilename = true;
      config = await api.saveConfig({ lastOutputFolder: dir });
      outputFolderDisplay.textContent = `Folder: ${config.lastOutputFolder}`;
    }
  });

  function askOverwriteConfirmation(
    existingPath: string,
    versionedPath: string
  ): Promise<string | null> {
    return new Promise((resolve) => {
      const existingName = existingPath.split(/[\\/]/).pop() || existingPath;
      const versionedName = versionedPath.split(/[\\/]/).pop() || versionedPath;
      overwriteMessage.textContent = `"${existingName}" already exists in the output folder. Would you like to save as "${versionedName}" or overwrite the existing file?`;

      const cleanup = () => {
        btnOverwriteCancel.onclick = null;
        btnOverwriteOrigin.onclick = null;
        btnOverwriteVersion.onclick = null;
        if (overwriteDialog.open) overwriteDialog.close();
      };

      btnOverwriteCancel.onclick = () => {
        cleanup();
        resolve(null);
      };
      btnOverwriteOrigin.onclick = () => {
        cleanup();
        resolve(existingPath);
      };
      btnOverwriteVersion.onclick = () => {
        cleanup();
        resolve(versionedPath);
      };

      overwriteDialog.showModal();
    });
  }

  // Real-time Progress & Log Listeners
  let logLineCount = 0;
  api.onBuildProgress((payload: { stage: string; percent: number; detail: string }) => {
    const stageNames: Record<string, string> = {
      assemble: 'Stage 1/5 · Assembling Timeline, Splits & Crossfades',
      loudnorm_pass1: 'Stage 2/5 · Loudnorm Pass 1 (Measuring LUFS & True Peak)',
      loudnorm_pass2: 'Stage 2/5 · Loudnorm Pass 2 (Mastering to -16 LUFS)',
      encode: 'Stage 3/5 · Encoding CBR MP3, Chapters & ID3v2.3 Metadata',
      verify: 'Stage 4/5 · Verifying Output Spec, Chapters & Loudness',
      transcribe: 'Stage 5/5 · Local Whisper Transcript (SRT/VTT) & Show Notes',
    };
    progressStageLabel.textContent = stageNames[payload.stage] || payload.stage;
    progressPercentLabel.textContent = `${payload.percent}%`;
    progressFill.style.width = `${payload.percent}%`;
    progressDetail.textContent = payload.detail;
  });

  api.onBuildLog((line: string) => {
    logLineCount++;
    logCountEl.textContent = String(logLineCount);
    ffmpegLogView.textContent += (ffmpegLogView.textContent ? '\n' : '') + line;
    ffmpegLogView.scrollTop = ffmpegLogView.scrollHeight;
  });

  btnCancelBuild.addEventListener('click', async () => {
    btnCancelBuild.disabled = true;
    progressDetail.textContent = 'Cancelling subprocess and cleaning up partial files...';
    await api.cancelBuild();
  });

  // Build Submission
  exportForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isBuilding) return;

    syncAriaInvalid(titleInput);
    const epTitle = titleInput.value.trim();
    if (!epTitle) {
      titleInput.focus();
      return;
    }

    let outFile = outputFilenameInput.value.trim();
    if (!outFile) {
      outFile = await api.sanitizeTitle(epTitle);
      outputFilenameInput.value = outFile;
    }
    if (!outFile.toLowerCase().endsWith('.mp3')) {
      outFile += '.mp3';
      outputFilenameInput.value = outFile;
    }

    const sep = config.lastOutputFolder.includes('/') ? '/' : '\\';
    const requestedOutputPath = `${config.lastOutputFolder.replace(/[\\/]$/, '')}${sep}${outFile}`;

    const pathCheck = await api.checkOutputPath(requestedOutputPath);
    let finalOutputPath = requestedOutputPath;
    if (pathCheck.exists) {
      const chosen = await askOverwriteConfirmation(requestedOutputPath, pathCheck.versionedPath);
      if (!chosen) return;
      finalOutputPath = chosen;
    }

    isBuilding = true;
    logLineCount = 0;
    logCountEl.textContent = '0';
    ffmpegLogView.textContent = '';
    resultPanel.classList.add('hidden');
    progressPanel.classList.remove('hidden');
    btnBuild.classList.add('hidden');
    btnCancelBuild.classList.remove('hidden');
    btnCancelBuild.disabled = false;
    renderTimeline();

    const profileId = getSelectedProfile();
    const bitrateKbps = getSelectedBitrateKbps();

    try {
      const buildResult = await api.startBuild({
        segments,
        encoding: {
          profileId,
          channels: profileId === 'mono_speech' ? 1 : 2,
          bitrateKbps,
        },
        metadata: {
          title: epTitle,
          artist: config.showName || 'Unassigned Show',
          album: config.showName || 'Unassigned Show',
          genre: 'Podcast',
          track: trackInput.value.trim() || undefined,
          date: dateInput.value.trim() || undefined,
          coverArtPath: getEffectiveCoverArtPath(),
        },
        outputFilePath: finalOutputPath,
        crossfadeMs: config.crossfadeMs || 30,
        chapters,
        silenceTrim: {
          enabled: chkSilenceTrim.checked,
          thresholdDb: Number(silenceThresholdInput.value) || -45,
          minSilenceDurationSec: Number(silenceMinDurInput.value) || 0.6,
          keepSilenceSec: Number(silenceKeepDurInput.value) || 0.2,
        },
        transcription: {
          enabled: chkTranscribe.checked,
          language: 'en',
        },
      });

      renderBuildResult(buildResult);
    } catch (err: any) {
      renderBuildResult({
        success: false,
        error: err?.message || 'Unexpected IPC error during build.',
        notes: [],
        warnings: [],
        intermediateFiles: {},
        outputs: [],
        logLines: [],
      });
    } finally {
      isBuilding = false;
      btnCancelBuild.classList.add('hidden');
      btnBuild.classList.remove('hidden');
      renderTimeline();
      await updateEstimatesAndValidation();
    }
  });

  function renderBuildResult(result: any) {
    if (result.cancelled) {
      progressStageLabel.textContent = 'Build Cancelled';
      progressPercentLabel.textContent = '—';
      progressFill.style.width = '0%';
      progressDetail.textContent = 'Subprocess stopped and partial output cleaned up.';
      return;
    }

    resultPanel.classList.remove('hidden');
    if (result.success) {
      resultStatusBadge.textContent = '✓ PUBLISH-READY';
      resultStatusBadge.className = 'status-badge pass';
    } else {
      resultStatusBadge.textContent = '✕ FAILED VERIFICATION';
      resultStatusBadge.className = 'status-badge fail';
      logDetails.open = true;
    }

    const primaryOutput = result.outputs?.[0];
    const comp = result.companionFiles || {};
    let html = '';

    if (!result.success && result.error) {
      html += `<div class="alert-item alert-error" style="margin-bottom:8px;"><strong>Build Failed:</strong> ${escapeHtml(
        result.error
      )}</div>`;
    }

    if (primaryOutput) {
      const modeText = primaryOutput.channels === 1 ? 'Mono (1 ch)' : 'Stereo (2 ch)';
      const chCount = primaryOutput.chaptersEmbeddedCount ?? 0;

      html += `
        <div class="metric-box" style="margin-bottom:8px;">
          <div class="metric-label">Deliverables &amp; Companion Files</div>
          <div style="font-size:0.76rem; word-break:break-all; margin:3px 0 6px 0;">${escapeHtml(
            primaryOutput.filePath
          )}</div>
          <div class="companion-buttons">
            <button type="button" class="btn btn-outline btn-xs" id="btn-reveal-output">▤ Show MP3 in Folder</button>
            ${
              comp.chaptersJsonPath
                ? `<button type="button" class="btn btn-outline btn-xs" id="btn-open-chapters-json">§ .chapters.json</button>`
                : ''
            }
            ${
              comp.srtPath
                ? `<button type="button" class="btn btn-outline btn-xs" id="btn-open-srt">≡ .srt</button>`
                : ''
            }
            ${
              comp.vttPath
                ? `<button type="button" class="btn btn-outline btn-xs" id="btn-open-vtt">⊕ .vtt</button>`
                : ''
            }
            ${
              comp.showNotesPath
                ? `<button type="button" class="btn btn-outline btn-xs" id="btn-open-shownotes">▤ .shownotes.md</button>`
                : ''
            }
          </div>
        </div>
        <div class="result-grid">
          <div class="metric-box">
            <div class="metric-label">Measured Loudness</div>
            <div class="metric-val">${primaryOutput.integratedLufs.toFixed(2)} LUFS</div>
          </div>
          <div class="metric-box">
            <div class="metric-label">Measured True Peak</div>
            <div class="metric-val">${primaryOutput.truePeakDbtp.toFixed(2)} dBTP</div>
          </div>
          <div class="metric-box">
            <div class="metric-label">Duration &amp; File Size</div>
            <div class="metric-val">${formatDuration(primaryOutput.duration)} · ${formatBytes(
        primaryOutput.fileSize
      )}</div>
          </div>
          <div class="metric-box">
            <div class="metric-label">Encoding Spec</div>
            <div class="metric-val">${primaryOutput.bitRateKbps} kbps CBR · ${modeText}</div>
          </div>
        </div>
        <div class="metric-box" style="font-size:0.74rem;">
          <div><strong>ID3v2.3 Verified:</strong> Title="${escapeHtml(
            primaryOutput.id3Tags?.title || ''
          )}" · Artist="${escapeHtml(primaryOutput.id3Tags?.artist || '')}" · Genre="${escapeHtml(
        primaryOutput.id3Tags?.genre || ''
      )}"</div>
          <div style="margin-top:2px;"><strong>Cover Art:</strong> ${
            primaryOutput.coverArtEmbedded
              ? '✓ Embedded (Attached Front Cover)'
              : 'No cover art embedded (Text tags only)'
          } · <strong>Chapters:</strong> ${
        chCount > 0 ? `✓ ${chCount} ID3v2 + Podcasting 2.0` : 'None'
      }</div>
        </div>
      `;
    }

    if (comp.showNotesMarkdown) {
      html += `
        <div class="metric-box" style="margin-top:8px;">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span class="metric-label">≡ Generated Show Notes &amp; Whisper Transcript Draft</span>
            <button type="button" class="btn btn-secondary btn-xs" id="btn-copy-shownotes">⧉ Copy Markdown</button>
          </div>
          <div class="shownotes-preview-box">${escapeHtml(comp.showNotesMarkdown)}</div>
        </div>
      `;
    }

    const allNotes: string[] = [...(result.notes || []), ...(result.warnings || [])];
    if (allNotes.length > 0) {
      html += `<div class="result-notes">`;
      for (const n of allNotes) {
        html += `<div class="alert-item alert-warn">ⓘ ${escapeHtml(n)}</div>`;
      }
      html += `</div>`;
    }

    if (!result.success && result.tempDir) {
      html += `
        <div style="margin-top:8px;">
          <button type="button" class="btn btn-outline btn-xs" id="btn-open-temp-debug">
            ⌕ Open Retained Temp Folder (${escapeHtml(result.tempDir)})
          </button>
        </div>
      `;
    }

    resultBody.innerHTML = html;

    document.getElementById('btn-reveal-output')?.addEventListener('click', () => {
      if (primaryOutput?.filePath) api.showItemInFolder(primaryOutput.filePath);
    });
    document.getElementById('btn-open-chapters-json')?.addEventListener('click', () => {
      if (comp.chaptersJsonPath) api.openPath(comp.chaptersJsonPath);
    });
    document.getElementById('btn-open-srt')?.addEventListener('click', () => {
      if (comp.srtPath) api.openPath(comp.srtPath);
    });
    document.getElementById('btn-open-vtt')?.addEventListener('click', () => {
      if (comp.vttPath) api.openPath(comp.vttPath);
    });
    document.getElementById('btn-open-shownotes')?.addEventListener('click', () => {
      if (comp.showNotesPath) api.openPath(comp.showNotesPath);
    });
    document.getElementById('btn-copy-shownotes')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      await navigator.clipboard.writeText(comp.showNotesMarkdown);
      btn.textContent = '✓ Copied!';
      setTimeout(() => {
        btn.textContent = '⧉ Copy Markdown';
      }, 1800);
    });
    document.getElementById('btn-open-temp-debug')?.addEventListener('click', () => {
      if (result.tempDir) api.openPath(result.tempDir);
    });
  }

  // Initialization
  async function init() {
    config = await api.getConfig();
    syncSettingsInputsFromConfig();

    const radio = document.querySelector(
      `input[name="encoding-profile"][value="${config.lastProfileId}"]`
    ) as HTMLInputElement | null;
    if (radio) radio.checked = true;
    populateBitrateOptions(config.lastProfileId);

    segments[0].filePath = config.introPath || '';
    segments[segments.length - 1].filePath = config.outroPath || '';

    if (segments[0].filePath) {
      await probeSegmentAtIndex(0);
    }
    if (segments[segments.length - 1].filePath) {
      await probeSegmentAtIndex(segments.length - 1);
    }

    syncSliderValue(chapterSlider, '00:00');
    syncSliderValue(splitterSlider, '00:00');
    renderTimeline();
    renderChaptersList();
    await refreshCoverArtDisplay();
  }

  init();
})();
