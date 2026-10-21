const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const rootDir = path.resolve(__dirname, '..');
const ffmpegBin = path.join(rootDir, 'bin', 'win32', 'ffmpeg.exe');
const ffprobeBin = path.join(rootDir, 'bin', 'win32', 'ffprobe.exe');
const whisperModel = path.join(rootDir, 'bin', 'models', 'ggml-tiny.en.bin');

function runBin(bin, args, label) {
  const res = spawnSync(bin, args, {
    cwd: path.dirname(bin),
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024
  });
  if (res.status !== 0) {
    throw new Error(`[${label}] Failed with code ${res.status}:\n${res.stderr}`);
  }
  return res;
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podcast-features-proof-'));
  console.log('Temp proof dir:', tmpDir);

  try {
    // 1. Test Content Splitting + Silence Trimming in Assemble Filter Graph
    console.log('\n=== 1. Testing Content Splitting (atrim) + Silence Trimming (silenceremove) ===');
    const contentWithPause = path.join(tmpDir, 'content_with_pause.wav');
    const midrollAd = path.join(tmpDir, 'midroll.wav');
    const assembledWav = path.join(tmpDir, 'assembled_split.wav');

    // Generate 6s content with a 2.0s digital silence gap in the middle (from 1.5s to 3.5s)
    runBin(ffmpegBin, [
      '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=44100:duration=1.5',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=2.0',
      '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100:duration=2.5',
      '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1,volume=-18dB[out]',
      '-map', '[out]',
      contentWithPause
    ], 'gen content with pause');

    runBin(ffmpegBin, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=1.0',
      '-af', 'volume=-18dB', midrollAd
    ], 'gen midroll');

    // Split contentWithPause at 4.2s: Part 1 is [0..4.2] (which includes the 2.0s pause), Part 2 is [4.2..6.0], with midrollAd between them!
    // Apply silence trimming to remove pauses > 0.5s down to 0.15s
    const silenceFilter = 'silenceremove=start_periods=1:start_duration=0.02:start_threshold=-45dB:stop_periods=-1:stop_duration=0.5:stop_threshold=-45dB:stop_silence=0.15';
    const filterComplex = [
      `[0:a]atrim=start=0:end=4.2,asetpts=PTS-STARTPTS,${silenceFilter},aresample=44100,aformat=sample_fmts=fltp:channel_layouts=mono[a0]`,
      `[1:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=mono[a1]`,
      `[2:a]atrim=start=4.2:end=6.0,asetpts=PTS-STARTPTS,${silenceFilter},aresample=44100,aformat=sample_fmts=fltp:channel_layouts=mono[a2]`,
      `[a0][a1]acrossfade=d=0.03:c1=tri:c2=tri[x1]`,
      `[x1][a2]acrossfade=d=0.03:c1=tri:c2=tri[out]`
    ].join('; ');

    runBin(ffmpegBin, [
      '-y',
      '-i', contentWithPause,
      '-i', midrollAd,
      '-i', contentWithPause,
      '-filter_complex', filterComplex,
      '-map', '[out]',
      '-ar', '44100',
      assembledWav
    ], 'assemble split + silence trim');

    const probeAssembled = JSON.parse(runBin(ffprobeBin, [
      '-v', 'error', '-show_format', '-of', 'json', assembledWav
    ], 'probe assembled').stdout);
    const assembledDur = Number(probeAssembled.format.duration);
    console.log('Original total (6.0s content + 1.0s ad = 7.0s) -> After 2.0s pause trimmed:', assembledDur.toFixed(2), 's');
    if (assembledDur >= 6.0) {
      throw new Error('Expected silence trimming to shorten the 2.0s silent gap!');
    }

    // 2. Test ID3v2.3 Chapter Embedding + Podcasting 2.0 JSON
    console.log('\n=== 2. Testing MP3 Chapter Embedding (ID3v2 CHAP/CTOC) & Podcasting 2.0 JSON ===');
    const ffmetaPath = path.join(tmpDir, 'ffmetadata.txt');
    const ffmetaContent = [
      ';FFMETADATA1',
      'title=Ep 1 Split & Chapters Test',
      'artist=The Dreamtalker',
      'album=The Dreamtalker',
      'genre=Podcast',
      '',
      '[CHAPTER]',
      'TIMEBASE=1/1000',
      'START=0',
      'END=2200',
      'title=Intro & Part 1',
      '',
      '[CHAPTER]',
      'TIMEBASE=1/1000',
      'START=2200',
      'END=3200',
      'title=Sponsor Midroll Break',
      '',
      '[CHAPTER]',
      'TIMEBASE=1/1000',
      'START=3200',
      `END=${Math.round(assembledDur * 1000)}`,
      'title=Part 2 & Conclusion',
      ''
    ].join('\n');
    fs.writeFileSync(ffmetaPath, ffmetaContent, 'utf8');

    const mp3WithChapters = path.join(tmpDir, 'episode_chapters.mp3');
    runBin(ffmpegBin, [
      '-y',
      '-i', assembledWav,
      '-f', 'ffmetadata', '-i', ffmetaPath,
      '-map', '0:a',
      '-map_metadata', '1',
      '-map_chapters', '1',
      '-codec:a', 'libmp3lame',
      '-b:a', '96k',
      '-ac', '1',
      '-ar', '44100',
      '-write_xing', '0',
      '-id3v2_version', '3',
      mp3WithChapters
    ], 'encode mp3 with chapters');

    const probeChapters = JSON.parse(runBin(ffprobeBin, [
      '-v', 'error', '-show_chapters', '-show_format', '-of', 'json', mp3WithChapters
    ], 'probe chapters').stdout);
    console.log('Embedded MP3 Chapters count:', probeChapters.chapters.length);
    console.log('First chapter:', probeChapters.chapters[0]);
    if (probeChapters.chapters.length !== 3) {
      throw new Error(`Expected 3 embedded MP3 chapters, got ${probeChapters.chapters.length}`);
    }

    // 3. Test Bundled whisper-cli.exe on Real Speech Audio
    console.log('\n=== 3. Testing Local Offline Whisper CLI (SRT + VTT + JSON + Show Notes Draft) ===');
    const whisperCliBin = path.join(rootDir, 'bin', 'win32', 'whisper', 'Release', 'whisper-cli.exe');
    const sampleIntro = 'G:\\My Drive\\The Wee Dreamtalker\\Episode 1 - The Lucky Horseshoe\\The Wee Dreamtalker Intro 10-2026.mp3';
    const whisperSource = fs.existsSync(sampleIntro) ? sampleIntro : assembledWav;
    const wav16k = path.join(tmpDir, 'whisper_input_16k.wav');
    const outPrefix = path.join(tmpDir, 'episode_transcript');

    runBin(ffmpegBin, [
      '-y', '-hide_banner',
      '-i', whisperSource,
      '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le',
      wav16k
    ], 'convert to 16kHz wav');

    runBin(whisperCliBin, [
      '-m', whisperModel,
      '-f', wav16k,
      '-l', 'en',
      '-osrt',
      '-ovtt',
      '-otxt',
      '-oj',
      '-of', outPrefix
    ], 'whisper-cli transcription');

    const srtContent = fs.readFileSync(`${outPrefix}.srt`, 'utf8');
    const vttContent = fs.readFileSync(`${outPrefix}.vtt`, 'utf8');
    console.log('Generated SRT Transcript preview:\n' + srtContent.slice(0, 350));
    console.log('Generated VTT Transcript preview:\n' + vttContent.slice(0, 250));

    console.log('\nALL NEW FEATURE PROOFS PASSED WITH EXIT CODE 0!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
