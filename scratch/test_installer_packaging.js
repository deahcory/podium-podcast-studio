const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { resolveBundledBinaries } = require('../dist/engine/subprocess');

async function main() {
  const rootDir = path.resolve(__dirname, '..');
  const releaseDir = path.join(rootDir, 'release');

  console.log('1. Verifying generated Windows, macOS, and Linux installer artifacts in release/...');
  const expectedArtifacts = [
    { name: 'Podium Podcast Studio-Setup-1.0.0-x64.exe', minSize: 100 * 1024 * 1024 },
    { name: 'Podium Podcast Studio-Portable-1.0.0-x64.exe', minSize: 100 * 1024 * 1024 },
    { name: 'Podium Podcast Studio-1.0.0-mac-x64.zip', minSize: 100 * 1024 * 1024 },
    { name: 'Install-Podium-Podcast-Studio-1.0.0-mac.command', minSize: 200 },
    { name: 'Podium Podcast Studio-1.0.0-linux-x64.tar.gz', minSize: 100 * 1024 * 1024 },
    { name: 'Podium-Podcast-Studio-1.0.0-linux-x64-install.sh', minSize: 200 },
  ];

  for (const item of expectedArtifacts) {
    const fullPath = path.join(releaseDir, item.name);
    assert(fs.existsSync(fullPath), `Missing installer artifact: ${item.name}`);
    const size = fs.statSync(fullPath).size;
    assert(
      size >= item.minSize,
      `Artifact ${item.name} is unexpectedly small (${size} bytes < ${item.minSize} bytes)`
    );
    console.log(`   ✓ ${item.name} (${(size / (1024 * 1024)).toFixed(2)} MB)`);
  }

  console.log('2. Verifying unpacked resources layout for packaged Windows & Linux builds...');
  const winResources = path.join(releaseDir, 'win-unpacked', 'resources');
  assert(fs.existsSync(path.join(winResources, 'app.asar')), 'win-unpacked app.asar must exist');
  assert(
    fs.existsSync(path.join(winResources, 'bin', 'win32', 'ffmpeg.exe')),
    'win-unpacked ffmpeg.exe must exist'
  );
  assert(
    fs.existsSync(path.join(winResources, 'bin', 'win32', 'ffprobe.exe')),
    'win-unpacked ffprobe.exe must exist'
  );
  assert(
    fs.existsSync(path.join(winResources, 'bin', 'win32', 'whisper', 'Release', 'whisper-cli.exe')),
    'win-unpacked whisper-cli.exe must exist'
  );
  assert(
    fs.existsSync(path.join(winResources, 'bin', 'models', 'ggml-tiny.en.bin')),
    'win-unpacked ggml-tiny.en.bin must exist'
  );

  const linuxResources = path.join(releaseDir, 'linux-unpacked', 'resources');
  assert(fs.existsSync(path.join(linuxResources, 'app.asar')), 'linux-unpacked app.asar must exist');
  assert(
    fs.existsSync(path.join(linuxResources, 'bin', 'linux', 'ffmpeg')),
    'linux-unpacked ffmpeg must exist'
  );
  assert(
    fs.existsSync(path.join(linuxResources, 'bin', 'linux', 'ffprobe')),
    'linux-unpacked ffprobe must exist'
  );
  assert(
    fs.existsSync(path.join(linuxResources, 'bin', 'models', 'ggml-tiny.en.bin')),
    'linux-unpacked ggml-tiny.en.bin must exist'
  );

  console.log('3. Verifying resolveBundledBinaries against packaged process.resourcesPath...');
  const prevResourcesPath = process.resourcesPath;
  process.resourcesPath = winResources;
  try {
    const resolved = resolveBundledBinaries('/non-existent-dev-root');
    assert(
      resolved.ffmpegPath.startsWith(winResources),
      `Expected ffmpegPath inside win-unpacked resources, got ${resolved.ffmpegPath}`
    );
    assert(
      resolved.ffprobePath.startsWith(winResources),
      `Expected ffprobePath inside win-unpacked resources, got ${resolved.ffprobePath}`
    );
    assert(
      resolved.whisperCliPath.startsWith(winResources),
      `Expected whisperCliPath inside win-unpacked resources, got ${resolved.whisperCliPath}`
    );
    assert(
      resolved.whisperModelPath.startsWith(winResources),
      `Expected whisperModelPath inside win-unpacked resources, got ${resolved.whisperModelPath}`
    );
  } finally {
    process.resourcesPath = prevResourcesPath;
  }

  console.log('\nALL CROSS-PLATFORM INSTALLER VERIFICATIONS PASSED WITH EXIT CODE 0!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
