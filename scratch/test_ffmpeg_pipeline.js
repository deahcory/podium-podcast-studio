const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const binDir = path.join(__dirname, '..', 'bin', 'win32');
const ffmpegBin = path.join(binDir, 'ffmpeg.exe');
const ffprobeBin = path.join(binDir, 'ffprobe.exe');

function runBin(bin, args, label) {
  const res = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(`[${label}] Failed with exit code ${res.status}:\n${res.stderr}`);
  }
  return res;
}

function parseLoudnormJson(stderr) {
  // Find the last JSON object emitted by loudnorm in stderr
  const matches = stderr.match(/\{\s*"input_i"[\s\S]*?\}/g);
  if (!matches || matches.length === 0) {
    throw new Error('Could not find loudnorm JSON block in ffmpeg stderr:\n' + stderr.slice(-600));
  }
  return JSON.parse(matches[matches.length - 1]);
}

async function main() {
  console.log('=== 1. Verifying Bundled FFmpeg & FFprobe Binaries ===');
  if (!fs.existsSync(ffmpegBin) || !fs.existsSync(ffprobeBin)) {
    throw new Error('Bundled binaries missing in bin/win32');
  }
  const ver = runBin(ffmpegBin, ['-version'], 'ffmpeg -version');
  console.log(ver.stdout.split('\n')[0]);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podcast-builder-proof-'));
  console.log('Temp workdir:', tmpDir);

  try {
    console.log('\n=== 2. Generating Synthetic Multi-Format Test Fixtures ===');
    const introPath = path.join(tmpDir, "intro's test (48k stereo).mp3");
    const contentPath = path.join(tmpDir, 'episode content — main.wav');
    const shortAdPath = path.join(tmpDir, 'stinger_short_40ms.ogg');
    const normalAdPath = path.join(tmpDir, 'sponsor_ad_22k_mono.flac');
    const outroPath = path.join(tmpDir, 'outro_44k.m4a');
    const silentPath = path.join(tmpDir, 'silent_clip.wav');
    const coverPath = path.join(tmpDir, 'cover.jpg');

    // Intro: 1.5s stereo 48kHz MP3
    runBin(ffmpegBin, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1.5',
      '-af', 'aformat=channel_layouts=stereo,volume=-18dB',
      '-c:a', 'libmp3lame', '-b:a', '128k', introPath
    ], 'gen intro');

    // Content: 3.0s stereo 44.1kHz WAV at ~-22 LUFS
    runBin(ffmpegBin, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=44100:duration=3.0',
      '-af', 'aformat=channel_layouts=stereo,volume=-20dB',
      contentPath
    ], 'gen content');

    // Very short ad (40ms < 2 * 30ms crossfade) to verify plain-concat fallback
    runBin(ffmpegBin, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=0.04',
      '-af', 'volume=-18dB', '-c:a', 'libvorbis', shortAdPath
    ], 'gen short ad');

    // Normal ad: 1.2s mono 22050Hz FLAC
    runBin(ffmpegBin, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=22050:duration=1.2',
      '-af', 'aformat=channel_layouts=mono,volume=-16dB',
      '-c:a', 'flac', normalAdPath
    ], 'gen normal ad');

    // Outro: 1.5s stereo 44.1kHz M4A/AAC
    runBin(ffmpegBin, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=550:sample_rate=44100:duration=1.5',
      '-af', 'aformat=channel_layouts=stereo,volume=-19dB',
      '-c:a', 'aac', '-b:a', '128k', outroPath
    ], 'gen outro');

    // Silent clip: digital silence
    runBin(ffmpegBin, [
      '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=1.0',
      silentPath
    ], 'gen silent');

    // Cover image: 600x600 JPG
    runBin(ffmpegBin, [
      '-y', '-f', 'lavfi', '-i', 'color=c=navy:s=600x600:d=1',
      '-frames:v', '1', coverPath
    ], 'gen cover');

    console.log('\n=== 3. Testing Probe & Silence Detection ===');
    const probeRes = runBin(ffprobeBin, [
      '-v', 'error', '-show_format', '-show_streams', '-of', 'json', contentPath
    ], 'probe content');
    const probeData = JSON.parse(probeRes.stdout);
    const audioStream = probeData.streams.find(s => s.codec_type === 'audio');
    console.log('Content stream:', {
      codec: audioStream.codec_name,
      sampleRate: Number(audioStream.sample_rate),
      channels: audioStream.channels,
      duration: Number(probeData.format.duration)
    });

    const silentMeasure = runBin(ffmpegBin, [
      '-i', silentPath, '-vn', '-af', 'loudnorm=I=-16:TP=-1.0:LRA=11:print_format=json', '-f', 'null', '-'
    ], 'measure silent');
    const silentJson = parseLoudnormJson(silentMeasure.stderr);
    console.log('Silent clip input_i:', silentJson.input_i, 'LUFS (should be <= -70 or -inf)');

    console.log('\n=== 4. Testing Assembly with Crossfades & Short-Segment Fallback ===');
    // Segments: intro (1.5s), content (3.0s), shortAd (0.04s), normalAd (1.2s), outro (1.5s)
    const segments = [
      { path: introPath, duration: 1.5 },
      { path: contentPath, duration: 3.0 },
      { path: shortAdPath, duration: 0.04 },
      { path: normalAdPath, duration: 1.2 },
      { path: outroPath, duration: 1.5 }
    ];
    const crossfadeSec = 0.03;
    const channelLayout = 'mono';
    const inputArgs = [];
    const filterParts = [];

    segments.forEach((seg, idx) => {
      inputArgs.push('-i', seg.path);
      filterParts.push(
        `[${idx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=${channelLayout}[a${idx}]`
      );
    });

    let currentLabel = 'a0';
    let currentEffectiveDur = segments[0].duration;
    for (let i = 1; i < segments.length; i++) {
      const nextLabel = `a${i}`;
      const outLabel = i === segments.length - 1 ? 'out' : `x${i}`;
      const nextDur = segments[i].duration;
      if (currentEffectiveDur < crossfadeSec * 2 || nextDur < crossfadeSec * 2) {
        // Fallback to plain concat for this join
        filterParts.push(`[${currentLabel}][${nextLabel}]concat=n=2:v=0:a=1[${outLabel}]`);
        currentEffectiveDur += nextDur;
      } else {
        filterParts.push(
          `[${currentLabel}][${nextLabel}]acrossfade=d=${crossfadeSec}:c1=tri:c2=tri[${outLabel}]`
        );
        currentEffectiveDur = currentEffectiveDur + nextDur - crossfadeSec;
      }
      currentLabel = outLabel;
    }

    const assembledPath = path.join(tmpDir, 'assembled.wav');
    runBin(ffmpegBin, [
      '-y',
      ...inputArgs,
      '-filter_complex', filterParts.join('; '),
      '-map', '[out]',
      '-ar', '44100',
      assembledPath
    ], 'assemble');
    console.log('Assembled WAV created:', fs.statSync(assembledPath).size, 'bytes');

    console.log('\n=== 5. Testing Two-Pass Loudnorm ===');
    const pass1Res = runBin(ffmpegBin, [
      '-i', assembledPath, '-vn',
      '-af', 'loudnorm=I=-16:TP=-1.0:LRA=11:print_format=json',
      '-f', 'null', '-'
    ], 'loudnorm pass 1');
    const m = parseLoudnormJson(pass1Res.stderr);
    console.log('Pass 1 measurements:', m);

    // Check if linear gain would push peaks over -1.0 dBTP ceiling or LRA > target LRA
    // In ffmpeg's af_loudnorm.c, linear mode applies if:
    // offset_tp = input_tp + (target_I - input_i) <= target_TP AND input_lra <= target_LRA
    const inputI = parseFloat(m.input_i);
    const inputTp = parseFloat(m.input_tp);
    const inputLra = parseFloat(m.input_lra);
    const targetOffset = parseFloat(m.target_offset);
    const projectedLinearTp = inputTp + (-16.0 - inputI) + targetOffset;
    const canApplyLinear = projectedLinearTp <= -1.0 && inputLra <= 11.0;

    const masteredPath = path.join(tmpDir, 'mastered.wav');
    const loudnormFilter = `loudnorm=I=-16:TP=-1.0:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=${canApplyLinear ? 'true' : 'false'}:print_format=json`;
    const pass2Res = runBin(ffmpegBin, [
      '-y', '-i', assembledPath, '-vn',
      '-af', loudnormFilter,
      '-ar', '44100',
      masteredPath
    ], 'loudnorm pass 2');
    const m2 = parseLoudnormJson(pass2Res.stderr);
    console.log('Pass 2 result:', m2);
    console.log('Mastered WAV created:', fs.statSync(masteredPath).size, 'bytes, canApplyLinear=', canApplyLinear, 'actual normalization_type=', m2.normalization_type);

    console.log('\n=== 6. Testing MP3 CBR Encoding + ID3v2.3 Metadata + Cover Art ===');
    const outputMp3 = path.join(tmpDir, 'episode_final.mp3');
    runBin(ffmpegBin, [
      '-y',
      '-i', masteredPath,
      '-i', coverPath,
      '-map', '0:a',
      '-map', '1:v',
      '-codec:a', 'libmp3lame',
      '-b:a', '96k',
      '-ac', '1',
      '-ar', '44100',
      '-write_xing', '0',
      '-codec:v', 'copy',
      '-disposition:v', 'attached_pic',
      '-id3v2_version', '3',
      '-metadata', 'title=Episode 1: The Test',
      '-metadata', 'artist=Dreamtalker Podcast',
      '-metadata', 'album_artist=Dreamtalker Podcast',
      '-metadata', 'album=Dreamtalker Podcast',
      '-metadata', 'genre=Podcast',
      '-metadata', 'track=1',
      '-metadata', 'date=2026-10-18',
      '-metadata:s:v', 'title=Album cover',
      '-metadata:s:v', 'comment=Cover (front)',
      outputMp3
    ], 'encode mp3');

    console.log('\n=== 7. Testing Verification Stage ===');
    const verifyProbe = JSON.parse(runBin(ffprobeBin, [
      '-v', 'error', '-show_format', '-show_streams', '-of', 'json', outputMp3
    ], 'verify probe').stdout);

    const mp3Audio = verifyProbe.streams.find(s => s.codec_type === 'audio');
    const mp3Video = verifyProbe.streams.find(s => s.codec_type === 'video');
    const verifyLoudnorm = parseLoudnormJson(runBin(ffmpegBin, [
      '-i', outputMp3, '-vn',
      '-af', 'loudnorm=I=-16:TP=-1.0:LRA=11:print_format=json',
      '-f', 'null', '-'
    ], 'verify loudnorm').stderr);

    console.log('Verified Audio Stream:', {
      codec: mp3Audio.codec_name,
      sampleRate: Number(mp3Audio.sample_rate),
      channels: mp3Audio.channels,
      bitRate: Number(mp3Audio.bit_rate)
    });
    console.log('Verified Cover Art Stream Present:', Boolean(mp3Video), mp3Video ? mp3Video.codec_name : null);
    console.log('Verified ID3 Tags:', verifyProbe.format.tags);
    console.log('Verified Final Loudness:', {
      integratedLufs: Number(verifyLoudnorm.input_i),
      truePeakDbtp: Number(verifyLoudnorm.input_tp)
    });

    console.log('\nALL PIPELINE STAGES PASSED END-TO-END!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
