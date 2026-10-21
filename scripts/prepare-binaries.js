const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');
const { spawnSync } = require('child_process');

const FFMPEG_RELEASE_BASE =
  'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1';

function createIcoFromPngBuffer(pngBuffer) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(0, 6);
  header.writeUInt8(0, 7);
  header.writeUInt8(0, 8);
  header.writeUInt8(0, 9);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(pngBuffer.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, pngBuffer]);
}

async function downloadAndGunzip(url, destPath) {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size > 1_000_000) {
    console.log(`  ✓ Already cached: ${path.relative(process.cwd(), destPath)} (${(fs.statSync(destPath).size / 1048576).toFixed(1)} MB)`);
    return;
  }
  console.log(`  ↓ Downloading ${path.basename(url)} -> ${path.relative(process.cwd(), destPath)}...`);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const res = await fetch(url);
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  }
  const tmpPath = `${destPath}.tmp`;
  await pipeline(
    Readable.fromWeb(res.body),
    zlib.createGunzip(),
    fs.createWriteStream(tmpPath)
  );
  fs.renameSync(tmpPath, destPath);
  try {
    fs.chmodSync(destPath, 0o755);
  } catch {
    // Ignore on Windows
  }
  console.log(`  ✓ Saved ${path.relative(process.cwd(), destPath)} (${(fs.statSync(destPath).size / 1048576).toFixed(1)} MB)`);
}

async function main() {
  const rootDir = path.resolve(__dirname, '..');
  const buildDir = path.join(rootDir, 'build');
  fs.mkdirSync(buildDir, { recursive: true });

  const iconPng = path.join(buildDir, 'icon.png');
  const iconIco = path.join(buildDir, 'icon.ico');
  const winFfmpeg = path.join(rootDir, 'bin', 'win32', 'ffmpeg.exe');

  if ((!fs.existsSync(iconPng) || !fs.existsSync(iconIco)) && fs.existsSync(winFfmpeg)) {
    console.log('Generating application icons in build/...');
    const icon256 = path.join(buildDir, 'icon-256.png');
    spawnSync(winFfmpeg, [
      '-y', '-f', 'lavfi', '-i', 'color=c=0x0f172a:s=512x512:d=1',
      '-vf', 'drawbox=x=64:y=64:w=384:h=384:color=0x38bdf8@0.95:t=24,drawbox=x=196:y=136:w=120:h=180:color=0xf43f5e@1.0:t=fill,drawbox=x=156:y=340:w=200:h=28:color=0x38bdf8@1.0:t=fill,drawbox=x=242:y=368:w=28:h=64:color=0x38bdf8@1.0:t=fill',
      '-frames:v', '1', iconPng,
    ]);
    spawnSync(winFfmpeg, ['-y', '-i', iconPng, '-vf', 'scale=256:256', '-frames:v', '1', icon256]);
    fs.writeFileSync(iconIco, createIcoFromPngBuffer(fs.readFileSync(icon256)));
    fs.rmSync(icon256, { force: true });
  }

  console.log('Preparing cross-platform FFmpeg/FFprobe binaries (win32, darwin, linux)...');
  const targets = [
    {
      url: `${FFMPEG_RELEASE_BASE}/ffmpeg-darwin-x64.gz`,
      dest: path.join(rootDir, 'bin', 'darwin', 'ffmpeg'),
    },
    {
      url: `${FFMPEG_RELEASE_BASE}/ffprobe-darwin-x64.gz`,
      dest: path.join(rootDir, 'bin', 'darwin', 'ffprobe'),
    },
    {
      url: `${FFMPEG_RELEASE_BASE}/ffmpeg-linux-x64.gz`,
      dest: path.join(rootDir, 'bin', 'linux', 'ffmpeg'),
    },
    {
      url: `${FFMPEG_RELEASE_BASE}/ffprobe-linux-x64.gz`,
      dest: path.join(rootDir, 'bin', 'linux', 'ffprobe'),
    },
  ];

  for (const t of targets) {
    await downloadAndGunzip(t.url, t.dest);
  }

  console.log('All platform binaries (win32, darwin, linux) are ready for packaging.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
