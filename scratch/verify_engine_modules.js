const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { resolveBundledBinaries, runBinary } = require('../dist/engine/subprocess');
const { probeAudioFile, probeCoverImage } = require('../dist/engine/probe');
const { validateTimeline } = require('../dist/engine/timeline');
const { executePodcastBuildPipeline, resolveNonOverwritingOutputPath } = require('../dist/engine/pipeline');
const { sanitizeFilename } = require('../dist/engine/config');

async function main() {
  const rootDir = path.resolve(__dirname, '..');
  const { ffmpegPath, ffprobePath, whisperCliPath, whisperModelPath } = resolveBundledBinaries(rootDir);
  console.log('Using bundled binaries:', { ffmpegPath, ffprobePath, whisperCliPath, whisperModelPath });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podcast-engine-suite-'));
  try {
    console.log('\n1. Generating multi-format fixtures with spaces, apostrophes, and Unicode...');
    const introMp3 = path.join(tmpDir, "Intro's — Café 48kHz Stereo.mp3");
    const contentWav = path.join(tmpDir, 'Main Episode Content (44.1k Stereo).wav');
    const hotContentWav = path.join(tmpDir, 'Hot Clipped Content 0dBTP.wav');
    const silentWav = path.join(tmpDir, 'Digital Silence.wav');
    const shortStingerOgg = path.join(tmpDir, 'Stinger 35ms Short.ogg');
    const adFlac = path.join(tmpDir, 'Sponsor Ad 22kHz Mono.flac');
    const adOpus = path.join(tmpDir, 'Sponsor Ad 2 Opus.opus');
    const outroM4a = path.join(tmpDir, 'Show Outro 44.1kHz.m4a');
    const videoNoAudioMp4 = path.join(tmpDir, 'video_only_no_audio.mp4');
    const validCoverJpg = path.join(tmpDir, 'cover_art.jpg');
    const corruptCoverJpg = path.join(tmpDir, 'corrupt_cover.jpg');

    await runBinary(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1.5',
      '-af', 'aformat=channel_layouts=stereo,volume=-18dB',
      '-c:a', 'libmp3lame', '-b:a', '128k', introMp3,
    ]);
    await runBinary(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=44100:duration=3.5',
      '-af', 'aformat=channel_layouts=stereo,volume=-20dB',
      contentWav,
    ]);
    await runBinary(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=250:sample_rate=44100:duration=3.0',
      '-af', 'aformat=channel_layouts=stereo,volume=24dB',
      hotContentWav,
    ]);
    await runBinary(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=2.0',
      silentWav,
    ]);
    await runBinary(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=0.035',
      '-af', 'volume=-18dB', '-c:a', 'libvorbis', shortStingerOgg,
    ]);
    await runBinary(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=22050:duration=1.2',
      '-af', 'aformat=channel_layouts=mono,volume=-16dB',
      '-c:a', 'flac', adFlac,
    ]);
    await runBinary(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=1.2',
      '-af', 'aformat=channel_layouts=stereo,volume=-17dB',
      '-c:a', 'libopus', '-b:a', '96k', adOpus,
    ]);
    await runBinary(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=44100:duration=1.5',
      '-af', 'aformat=channel_layouts=stereo,volume=-19dB',
      '-c:a', 'aac', '-b:a', '128k', outroM4a,
    ]);
    await runBinary(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=1',
      '-an', '-c:v', 'libx264', videoNoAudioMp4,
    ]);
    await runBinary(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'color=c=0x0ea5e9:s=600x600:d=1',
      '-frames:v', '1', validCoverJpg,
    ]);
    fs.writeFileSync(corruptCoverJpg, 'not a real jpeg image payload');

    console.log('2. Testing probeAudioFile across formats and edge cases...');
    const pIntro = await probeAudioFile(ffprobePath, ffmpegPath, introMp3);
    const pContent = await probeAudioFile(ffprobePath, ffmpegPath, contentWav);
    const pHot = await probeAudioFile(ffprobePath, ffmpegPath, hotContentWav);
    console.log('pHot:', { integratedLufs: pHot.integratedLufs, truePeakDbtp: pHot.truePeakDbtp, isHotPeak: pHot.isHotPeak });
    const pSilent = await probeAudioFile(ffprobePath, ffmpegPath, silentWav);
    const pShort = await probeAudioFile(ffprobePath, ffmpegPath, shortStingerOgg);
    const pFlac = await probeAudioFile(ffprobePath, ffmpegPath, adFlac);
    const pOpus = await probeAudioFile(ffprobePath, ffmpegPath, adOpus);
    const pOutro = await probeAudioFile(ffprobePath, ffmpegPath, outroM4a);
    const pNoAudio = await probeAudioFile(ffprobePath, ffmpegPath, videoNoAudioMp4);

    assert.strictEqual(pIntro.valid, true, 'MP3 intro should be valid');
    assert.strictEqual(pContent.valid, true, 'WAV content should be valid');
    assert.strictEqual(pFlac.valid, true, 'FLAC ad should be valid');
    assert.strictEqual(pOpus.valid, true, 'Opus ad should be valid');
    assert.strictEqual(pOutro.valid, true, 'M4A/AAC outro should be valid');
    assert.strictEqual(pHot.isHotPeak, true, '0 dBTP content should be flagged as hot peak');
    assert.strictEqual(pSilent.isSilent, true, 'Silent clip should be flagged as isSilent');
    assert.strictEqual(pNoAudio.valid, false, 'Video with no audio stream must be rejected');
    assert(pNoAudio.error.includes('No audio stream'), 'Error must state no audio stream');

    console.log('3. Testing timeline validation (blocking silent Content)...');
    const invalidSilentTimeline = validateTimeline([
      { id: '1', type: 'intro', filePath: introMp3, probe: pIntro },
      { id: '2', type: 'content', filePath: silentWav, probe: pSilent },
      { id: '3', type: 'outro', filePath: outroM4a, probe: pOutro },
    ]);
    assert.strictEqual(invalidSilentTimeline.canBuild, false, 'Silent content must block build');

    console.log('4. Testing Full Build Pipeline — Mono Speech (96 kbps CBR) with Split Content, Midroll Ad, Chapters, Silence Trim & Whisper...');
    const monoOutputMp3 = path.join(tmpDir, `${sanitizeFilename('Ep 1: Test & Verify!')}.mp3`);
    const monoBuild = await executePodcastBuildPipeline(
      {
        segments: [
          { id: '1', type: 'intro', filePath: introMp3, probe: pIntro },
          { id: '2a', type: 'content', filePath: hotContentWav, probe: pHot, trimStart: 0, trimEnd: 1.5, partLabel: 'Part 1' },
          { id: '3', type: 'ad', filePath: shortStingerOgg, probe: pShort },
          { id: '4', type: 'ad', filePath: adFlac, probe: pFlac },
          { id: '2b', type: 'content', filePath: hotContentWav, probe: pHot, trimStart: 1.5, trimEnd: 3.0, partLabel: 'Part 2' },
          { id: '5', type: 'outro', filePath: outroM4a, probe: pOutro },
        ],
        encoding: { profileId: 'mono_speech', channels: 1, bitrateKbps: 96 },
        metadata: {
          title: 'Ep 1: Test & Verify!',
          artist: 'The Dreamtalker',
          album: 'The Dreamtalker',
          genre: 'Podcast',
          track: '1',
          date: '2026-10-18',
          coverArtPath: validCoverJpg,
        },
        chapters: [
          { id: 'ch1', title: 'Introduction', startTimeSec: 0 },
          { id: 'ch2', title: 'Episode Part 1', startTimeSec: 1.5 },
          { id: 'ch3', title: 'Sponsor Break', startTimeSec: 3.0 },
          { id: 'ch4', title: 'Episode Part 2', startTimeSec: 4.2 },
        ],
        silenceTrim: {
          enabled: true,
          thresholdDb: -42,
          minSilenceDurationSec: 0.75,
          keepSilenceSec: 0.25,
        },
        transcription: {
          enabled: true,
          generateSrt: true,
          generateVtt: true,
          generateShowNotes: true,
        },
        outputFilePath: monoOutputMp3,
        crossfadeMs: 30,
      },
      { ffmpegPath, ffprobePath, whisperCliPath, whisperModelPath }
    );

    assert.strictEqual(monoBuild.success, true, `Mono build failed: ${monoBuild.error}`);
    assert.strictEqual(monoBuild.outputs.length, 1);
    const monoDeliv = monoBuild.outputs[0];
    assert.strictEqual(monoDeliv.verified, true);
    assert.strictEqual(monoDeliv.channels, 1);
    assert.strictEqual(monoDeliv.sampleRate, 44100);
    assert.strictEqual(monoDeliv.coverArtEmbedded, true);
    assert.strictEqual(monoDeliv.chaptersEmbeddedCount, 4, `Expected 4 embedded ID3v2 chapters, got ${monoDeliv.chaptersEmbeddedCount}`);
    assert(monoBuild.companionFiles && fs.existsSync(monoBuild.companionFiles.chaptersJsonPath), 'Podcasting 2.0 chapters JSON must exist');
    assert(monoBuild.companionFiles && fs.existsSync(monoBuild.companionFiles.srtPath), 'SRT transcript must exist');
    assert(monoBuild.companionFiles && fs.existsSync(monoBuild.companionFiles.vttPath), 'VTT transcript must exist');
    assert(monoBuild.companionFiles && fs.existsSync(monoBuild.companionFiles.showNotesPath), 'Show notes Markdown must exist');
    assert(typeof monoBuild.companionFiles.showNotesMarkdown === 'string' && monoBuild.companionFiles.showNotesMarkdown.includes('## Chapters'), 'Show notes must include Chapters section');
    assert(Math.abs(monoDeliv.integratedLufs - -16.0) <= 0.5, `LUFS out of range: ${monoDeliv.integratedLufs}`);
    assert(monoDeliv.truePeakDbtp <= -0.9, `True peak too high: ${monoDeliv.truePeakDbtp}`);
    console.log('Mono Speech Deliverable Verified:', {
      lufs: monoDeliv.integratedLufs,
      tp: monoDeliv.truePeakDbtp,
      bitrate: monoDeliv.bitRateKbps,
      embeddedChapters: monoDeliv.chaptersEmbeddedCount,
      companionFiles: {
        chaptersJsonPath: monoBuild.companionFiles.chaptersJsonPath,
        srtPath: monoBuild.companionFiles.srtPath,
        vttPath: monoBuild.companionFiles.vttPath,
        showNotesPath: monoBuild.companionFiles.showNotesPath,
      },
      notes: monoBuild.notes,
      warnings: monoBuild.warnings,
    });

    console.log('5. Testing Stereo / Music (160 kbps CBR) with Corrupt Cover Art fallback...');
    const stereoOutputMp3 = path.join(tmpDir, 'stereo_episode.mp3');
    const stereoBuild = await executePodcastBuildPipeline(
      {
        segments: [
          { id: '1', type: 'intro', filePath: introMp3, probe: pIntro },
          { id: '2', type: 'content', filePath: contentWav, probe: pContent },
          { id: '3', type: 'ad', filePath: adOpus, probe: pOpus },
          { id: '4', type: 'outro', filePath: outroM4a, probe: pOutro },
        ],
        encoding: { profileId: 'stereo_music', channels: 2, bitrateKbps: 160 },
        metadata: {
          title: 'Stereo Episode Test',
          artist: 'The Dreamtalker',
          album: 'The Dreamtalker',
          genre: 'Podcast',
          coverArtPath: corruptCoverJpg,
        },
        outputFilePath: stereoOutputMp3,
        crossfadeMs: 30,
      },
      { ffmpegPath, ffprobePath, whisperCliPath, whisperModelPath }
    );

    assert.strictEqual(stereoBuild.success, true, `Stereo build failed: ${stereoBuild.error}`);
    const stereoDeliv = stereoBuild.outputs[0];
    assert.strictEqual(stereoDeliv.channels, 2);
    assert.strictEqual(stereoDeliv.coverArtEmbedded, false, 'Corrupt cover art should fall back to text tags only');
    assert(stereoBuild.notes.includes('no cover art embedded'), 'Must note no cover art embedded');
    console.log('Stereo / Music Deliverable Verified:', {
      lufs: stereoDeliv.integratedLufs,
      tp: stereoDeliv.truePeakDbtp,
      bitrate: stereoDeliv.bitRateKbps,
      notes: stereoBuild.notes,
      warnings: stereoBuild.warnings,
    });

    console.log('6. Testing Non-Overwriting Version Suffix...');
    const versioned = resolveNonOverwritingOutputPath(stereoOutputMp3, false);
    assert(versioned.endsWith('stereo_episode (v2).mp3'), `Expected (v2) suffix, got ${versioned}`);

    console.log('\nALL ENGINE MODULE TESTS PASSED WITH EXIT CODE 0!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
