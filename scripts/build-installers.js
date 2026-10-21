const fs = require('fs');
const path = require('path');
const os = require('os');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');
const { spawnSync } = require('child_process');
const { build, Platform, Arch } = require('electron-builder');

const rootDir = path.resolve(__dirname, '..');
const releaseDir = path.join(rootDir, 'release');

function runStep(title, cmd, args, cwd = rootDir) {
  console.log(`\n=== ${title} ===`);
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: false,
  });
  if (res.status !== 0) {
    throw new Error(`${title} failed with exit code ${res.status}`);
  }
}

function find7zaExe() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const cacheRoot = path.join(localAppData, 'electron-builder', 'Cache');
  if (fs.existsSync(cacheRoot)) {
    const stack = [cacheRoot];
    while (stack.length > 0) {
      const dir = stack.pop();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.name.toLowerCase() === '7za.exe') {
          return full;
        }
      }
    }
  }
  return '7za';
}

/**
 * Generates a self-contained Linux installer script (.sh) alongside the .tar.gz bundle
 * when cross-compiling from Windows so Linux users get a one-command desktop installer
 * that installs to ~/.local/opt/podcast-builder and creates a .desktop launcher.
 */
function writeLinuxInstallerScript(version, tarGzFilename) {
  const installerShPath = path.join(
    releaseDir,
    `Podium-Podcast-Studio-${version}-linux-x64-install.sh`
  );
  const script = `#!/usr/bin/env bash
set -euo pipefail

APP_NAME="Podium Podcast Studio"
APP_SLUG="podium-podcast-studio"
VERSION="${version}"
ARCHIVE_NAME="${tarGzFilename}"
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
ARCHIVE_PATH="\${SCRIPT_DIR}/\${ARCHIVE_NAME}"

INSTALL_DIR="\${HOME}/.local/opt/\${APP_SLUG}"
BIN_DIR="\${HOME}/.local/bin"
DESKTOP_DIR="\${HOME}/.local/share/applications"
ICON_DIR="\${HOME}/.local/share/icons/hicolor/512x512/apps"

if [[ ! -f "\${ARCHIVE_PATH}" ]]; then
  echo "Error: Cannot find \${ARCHIVE_NAME} next to this installer script."
  exit 1
fi

echo "Installing \${APP_NAME} v\${VERSION} to \${INSTALL_DIR}..."
rm -rf "\${INSTALL_DIR}"
mkdir -p "\${INSTALL_DIR}" "\${BIN_DIR}" "\${DESKTOP_DIR}" "\${ICON_DIR}"

tar -xzf "\${ARCHIVE_PATH}" -C "\${INSTALL_DIR}" --strip-components=1

chmod +x "\${INSTALL_DIR}/\${APP_SLUG}" || true
chmod +x "\${INSTALL_DIR}/resources/bin/linux/ffmpeg" 2>/dev/null || true
chmod +x "\${INSTALL_DIR}/resources/bin/linux/ffprobe" 2>/dev/null || true
chmod +x "\${INSTALL_DIR}/resources/bin/linux/whisper/Release/whisper-cli" 2>/dev/null || true

ln -sf "\${INSTALL_DIR}/\${APP_SLUG}" "\${BIN_DIR}/\${APP_SLUG}"

cat > "\${DESKTOP_DIR}/\${APP_SLUG}.desktop" <<EOF
[Desktop Entry]
Name=Podium Podcast Studio
Comment=Podium Podcast Studio — Offline Podcast Episode Builder with FFmpeg & Local Whisper
Exec="\${INSTALL_DIR}/\${APP_SLUG}" %U
Terminal=false
Type=Application
Categories=AudioVideo;Audio;
StartupWMClass=podium-podcast-studio
EOF

chmod +x "\${DESKTOP_DIR}/\${APP_SLUG}.desktop"
echo "✓ Installed \${APP_NAME}! Launch it from your application menu or run: \${BIN_DIR}/\${APP_SLUG}"
`;
  fs.writeFileSync(installerShPath, script.replace(/\r\n/g, '\n'), { mode: 0o755 });
  return installerShPath;
}

/**
 * Generates a macOS Gatekeeper-friendly installer script (.command) alongside the macOS .zip
 * bundle.
 */
function writeMacInstallerCommand(version, zipFilename) {
  const cmdPath = path.join(
    releaseDir,
    `Install-Podium-Podcast-Studio-${version}-mac.command`
  );
  const script = `#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
ZIP_PATH="\${SCRIPT_DIR}/${zipFilename}"
APP_BUNDLE="Podium Podcast Studio.app"
TMP_EXTRACT="\$(mktemp -d)"

if [[ ! -f "\${ZIP_PATH}" ]]; then
  echo "Error: Cannot find ${zipFilename} in \${SCRIPT_DIR}"
  exit 1
fi

echo "Extracting macOS application bundle..."
ditto -x -k "\${ZIP_PATH}" "\${TMP_EXTRACT}"

rm -rf "/Applications/\${APP_BUNDLE}"
if [[ -d "\${TMP_EXTRACT}/\${APP_BUNDLE}" ]]; then
  mv "\${TMP_EXTRACT}/\${APP_BUNDLE}" "/Applications/\${APP_BUNDLE}"
elif [[ -d "\${TMP_EXTRACT}/Electron.app" ]]; then
  mv "\${TMP_EXTRACT}/Electron.app" "/Applications/\${APP_BUNDLE}"
fi
rm -rf "\${TMP_EXTRACT}"

/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName 'Podium Podcast Studio'" "/Applications/\${APP_BUNDLE}/Contents/Info.plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Set :CFBundleName 'Podium Podcast Studio'" "/Applications/\${APP_BUNDLE}/Contents/Info.plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier 'com.podiumpodcaststudio.desktop'" "/Applications/\${APP_BUNDLE}/Contents/Info.plist" 2>/dev/null || true

xattr -cr "/Applications/\${APP_BUNDLE}" 2>/dev/null || true
chmod +x "/Applications/\${APP_BUNDLE}/Contents/Resources/bin/darwin/ffmpeg" 2>/dev/null || true
chmod +x "/Applications/\${APP_BUNDLE}/Contents/Resources/bin/darwin/ffprobe" 2>/dev/null || true
chmod +x "/Applications/\${APP_BUNDLE}/Contents/Resources/bin/darwin/whisper/Release/whisper-cli" 2>/dev/null || true

echo "✓ Installed /Applications/\${APP_BUNDLE}! Launching..."
open -a "/Applications/\${APP_BUNDLE}"
`;
  fs.writeFileSync(cmdPath, script.replace(/\r\n/g, '\n'), { mode: 0o755 });
  return cmdPath;
}

/**
 * Cross-packages a macOS .zip bundle from Windows by injecting app.asar and darwin extraResources
 * directly into the official electron-v35.7.5-darwin-x64.zip archive via 7za (preserving POSIX
 * framework symlinks inside the zip central directory).
 */
async function buildMacZipOnWindows(version) {
  fs.mkdirSync(releaseDir, { recursive: true });
  const electronPkg = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'node_modules', 'electron', 'package.json'), 'utf8')
  );
  const electronVer = electronPkg.version || '35.7.5';
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const cacheDir = path.join(localAppData, 'electron', 'Cache');
  fs.mkdirSync(cacheDir, { recursive: true });

  const cachedMacZip = path.join(cacheDir, `electron-v${electronVer}-darwin-x64.zip`);
  if (!fs.existsSync(cachedMacZip) || fs.statSync(cachedMacZip).size < 50_000_000) {
    const url = `https://github.com/electron/electron/releases/download/v${electronVer}/electron-v${electronVer}-darwin-x64.zip`;
    console.log(`  ↓ Downloading official Electron macOS runtime (${url})...`);
    const res = await fetch(url);
    if (!res.ok || !res.body) {
      throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
    }
    const tmpZip = `${cachedMacZip}.tmp`;
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmpZip));
    fs.renameSync(tmpZip, cachedMacZip);
  }

  let asarSource = path.join(releaseDir, 'win-unpacked', 'resources', 'app.asar');
  if (!fs.existsSync(asarSource)) {
    asarSource = path.join(releaseDir, 'linux-unpacked', 'resources', 'app.asar');
  }
  if (!fs.existsSync(asarSource)) {
    await build({
      targets: Platform.WINDOWS.createTarget(['dir'], Arch.x64),
    });
    asarSource = path.join(releaseDir, 'win-unpacked', 'resources', 'app.asar');
  }

  const outZipName = `Podium Podcast Studio-${version}-mac-x64.zip`;
  const outZipPath = path.join(releaseDir, outZipName);
  fs.copyFileSync(cachedMacZip, outZipPath);

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-bundle-stage-'));
  try {
    const resRoot = path.join(stageDir, 'Electron.app', 'Contents', 'Resources');
    const darwinBinDest = path.join(resRoot, 'bin', 'darwin');
    const modelsDest = path.join(resRoot, 'bin', 'models');
    fs.mkdirSync(darwinBinDest, { recursive: true });
    fs.mkdirSync(modelsDest, { recursive: true });

    fs.copyFileSync(asarSource, path.join(resRoot, 'app.asar'));
    fs.copyFileSync(
      path.join(rootDir, 'bin', 'darwin', 'ffmpeg'),
      path.join(darwinBinDest, 'ffmpeg')
    );
    fs.copyFileSync(
      path.join(rootDir, 'bin', 'darwin', 'ffprobe'),
      path.join(darwinBinDest, 'ffprobe')
    );
    for (const modelName of ['ggml-small.en.bin', 'ggml-silero-v5.1.2.bin', 'ggml-tiny.en.bin']) {
      const modelSrc = path.join(rootDir, 'bin', 'models', modelName);
      if (fs.existsSync(modelSrc)) {
        fs.copyFileSync(modelSrc, path.join(modelsDest, modelName));
      }
    }

    const sevenZa = find7zaExe();
    spawnSync(sevenZa, ['d', outZipPath, 'Electron.app/Contents/Resources/default_app.asar'], {
      cwd: stageDir,
      stdio: 'ignore',
    });
    runStep(
      'Injecting app.asar + macOS FFmpeg/FFprobe + Whisper model into macOS .app bundle zip',
      sevenZa,
      ['a', '-tzip', '-mx=1', outZipPath, 'Electron.app'],
      stageDir
    );
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  const cmdFile = writeMacInstallerCommand(version, outZipName);
  return [outZipPath, cmdFile];
}

async function buildPlatform(targetArg) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const version = pkg.version || '1.0.0';

  runStep('1. Preparing Icons & Multi-OS FFmpeg/FFprobe Binaries', process.execPath, [
    path.join('scripts', 'prepare-binaries.js'),
  ]);

  const tscBin = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
  runStep('2. Compiling TypeScript', process.execPath, [tscBin, '-p', 'tsconfig.json']);

  const wantWin = targetArg === 'win' || targetArg === 'all';
  const wantMac = targetArg === 'mac' || targetArg === 'all';
  const wantLinux = targetArg === 'linux' || targetArg === 'all';

  const builtArtifacts = [];

  if (wantWin) {
    const existingSetup = path.join(
      releaseDir,
      `Podium Podcast Studio-Setup-${version}-x64.exe`
    );
    const existingPortable = path.join(
      releaseDir,
      `Podium Podcast Studio-Portable-${version}-x64.exe`
    );
    console.log('\n=== Building Windows Installers (NSIS Setup .exe + Portable .exe) ===');
    const winFiles = await build({
      targets: Platform.WINDOWS.createTarget(['nsis', 'portable'], Arch.x64),
    });
    builtArtifacts.push(...winFiles);
    if (fs.existsSync(existingSetup) && !builtArtifacts.includes(existingSetup)) {
      builtArtifacts.push(existingSetup);
    }
    if (fs.existsSync(existingPortable) && !builtArtifacts.includes(existingPortable)) {
      builtArtifacts.push(existingPortable);
    }
  }

  if (wantMac) {
    if (process.platform === 'darwin') {
      console.log('\n=== Building Native macOS Installers (DMG + ZIP) ===');
      const macFiles = await build({
        targets: Platform.MAC.createTarget(['dmg', 'zip'], Arch.x64, Arch.arm64),
      });
      builtArtifacts.push(...macFiles);
    } else {
      console.log('\n=== Cross-Packaging macOS Application Bundle (.zip + .command Installer) ===');
      const macFiles = await buildMacZipOnWindows(version);
      builtArtifacts.push(...macFiles);
    }
  }

  if (wantLinux) {
    const linuxTargets =
      process.platform === 'linux' ? ['AppImage', 'deb', 'tar.gz'] : ['tar.gz'];
    console.log(`\n=== Building Linux Package (${linuxTargets.join(', ')}) ===`);
    const linuxFiles = await build({
      targets: Platform.LINUX.createTarget(linuxTargets, Arch.x64),
    });
    builtArtifacts.push(...linuxFiles);
    const tarArtifact = linuxFiles.find((f) => f.endsWith('.tar.gz'));
    if (tarArtifact) {
      const shFile = writeLinuxInstallerScript(version, path.basename(tarArtifact));
      builtArtifacts.push(shFile);
    }
  }

  console.log('\n============================================================');
  console.log('✓ INSTALLER BUILD COMPLETE! Artifacts in release/:');
  const allReleaseFiles = fs
    .readdirSync(releaseDir)
    .filter((f) => /\.(exe|zip|dmg|command|tar\.gz|AppImage|deb|sh)$/i.test(f) && !f.includes('__uninstaller'));
  for (const name of allReleaseFiles) {
    const full = path.join(releaseDir, name);
    if (fs.statSync(full).isFile()) {
      const mb = (fs.statSync(full).size / (1024 * 1024)).toFixed(2);
      console.log(`  • ${name} (${mb} MB)`);
    }
  }
  console.log('============================================================\n');
}

const arg = (process.argv[2] || 'all').replace(/^--+/, '').toLowerCase();
buildPlatform(arg).catch((err) => {
  console.error('\nInstaller build failed:', err);
  process.exit(1);
});
