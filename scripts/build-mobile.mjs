#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import zlib from 'node:zlib';

const rootDir = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const APP_VERSION = String(pkg.version || '2.0.0');
const [verMaj = '2', verMin = '0', verPat = '0'] = APP_VERSION.split('.');
const APP_BUILD_CODE = Number(verMaj) * 10000 + Number(verMin) * 100 + Number(verPat);
const args = process.argv.slice(2);

const getArg = (prefix, fallback) => {
  const match = args.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
};

const platform = getArg('--platform=', 'all').toLowerCase(); // 'all' | 'android' | 'ios'
const skipBuild = args.includes('--skip-build');
const dryRun = args.includes('--dry-run');

function run(cmd) {
  console.log(`\n> ${cmd}`);
  if (dryRun) return;
  execSync(cmd, { stdio: 'inherit', cwd: rootDir });
}

function ensureDirExists(relPath) {
  return fs.existsSync(path.join(rootDir, relPath));
}

function findFiles(dir, predicate) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findFiles(full, predicate));
    } else if (predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

function patchIosFullscreen() {
  const plistPath = path.join(rootDir, 'ios', 'App', 'App', 'Info.plist');
  if (!fs.existsSync(plistPath)) return;
  let content = fs.readFileSync(plistPath, 'utf8');
  let changed = false;

  const ensurePlistBool = (key, boolVal) => {
    const tag = `<${boolVal}/>`;
    const keyRegex = new RegExp(`(<key>${key}<\\/key>\\s*)<(?:true|false)\\s*\\/>`, 'i');
    if (keyRegex.test(content)) {
      const next = content.replace(keyRegex, `$1${tag}`);
      if (next !== content) {
        content = next;
        changed = true;
      }
    } else if (content.includes('</dict>')) {
      content = content.replace(
        /<\/dict>(?![\s\S]*<\/dict>)/,
        `\t<key>${key}</key>\n\t${tag}\n</dict>`
      );
      changed = true;
    }
  };

  ensurePlistBool('UIStatusBarHidden', true);
  ensurePlistBool('UIViewControllerBasedStatusBarAppearance', false);
  ensurePlistBool('UIRequiresFullScreen', true);
  ensurePlistBool('UIFileSharingEnabled', true);
  ensurePlistBool('LSSupportsOpeningDocumentsInPlace', true);

  const ensureLandscapeArray = (key) => {
    const landscapeArray = `<key>${key}</key>\n\t<array>\n\t\t<string>UIInterfaceOrientationLandscapeLeft</string>\n\t\t<string>UIInterfaceOrientationLandscapeRight</string>\n\t</array>`;
    const keyRegex = new RegExp(`<key>${key.replace('~', '\\~')}<\\/key>\\s*<array>[\\s\\S]*?<\\/array>`, 'i');
    if (keyRegex.test(content)) {
      const next = content.replace(keyRegex, landscapeArray);
      if (next !== content) {
        content = next;
        changed = true;
      }
    } else if (content.includes('</dict>')) {
      content = content.replace(
        /<\/dict>(?![\s\S]*<\/dict>)/,
        `\t${landscapeArray}\n</dict>`
      );
      changed = true;
    }
  };

  ensureLandscapeArray('UISupportedInterfaceOrientations');
  ensureLandscapeArray('UISupportedInterfaceOrientations~ipad');

  const ensurePlistString = (key, strVal) => {
    const keyRegex = new RegExp(`(<key>${key}<\\/key>\\s*)<string>[^<]*<\\/string>`, 'i');
    if (keyRegex.test(content)) {
      const next = content.replace(keyRegex, `$1<string>${strVal}</string>`);
      if (next !== content) {
        content = next;
        changed = true;
      }
    } else if (content.includes('</dict>')) {
      content = content.replace(
        /<\/dict>(?![\s\S]*<\/dict>)/,
        `\t<key>${key}</key>\n\t<string>${strVal}</string>\n</dict>`
      );
      changed = true;
    }
  };
  ensurePlistString('CFBundleShortVersionString', APP_VERSION);
  ensurePlistString('CFBundleVersion', String(APP_BUILD_CODE));
  ensurePlistString(
    'NSMicrophoneUsageDescription',
    'CrazyFootball uses your microphone for live multiplayer voice chat.'
  );

  if (!content.includes('NSAppTransportSecurity') && content.includes('</dict>')) {
    content = content.replace(
      /<\/dict>(?![\s\S]*<\/dict>)/,
      `\t<key>NSAppTransportSecurity</key>\n\t<dict>\n\t\t<key>NSAllowsArbitraryLoads</key>\n\t\t<true/>\n\t</dict>\n</dict>`
    );
    changed = true;
  }

  if (changed && !dryRun) {
    fs.writeFileSync(plistPath, content, 'utf8');
    console.log(` - Patched iOS Info.plist for landscape fullscreen, ATS networking, mic permission + v${APP_VERSION} (${APP_BUILD_CODE})`);
  }

  // Disable iOS Shake-to-Undo, 3-finger Undo, and configure game-style AVAudioSession (.ambient, silences on background, hides Now Playing)
  const appDelegatePath = path.join(rootDir, 'ios', 'App', 'App', 'AppDelegate.swift');
  if (fs.existsSync(appDelegatePath)) {
    let swift = fs.readFileSync(appDelegatePath, 'utf8');
    let swiftChanged = false;
    if (!swift.includes('import AVFoundation')) {
      swift = `import AVFoundation\n${swift}`;
      swiftChanged = true;
    }
    if (!swift.includes('applicationSupportsShakeToEdit')) {
      const injected = swift.replace(
        /(func\s+application\([^\)]*didFinishLaunchingWithOptions[^\)]*\)\s*->\s*Bool\s*\{)/,
        `$1\n        application.applicationSupportsShakeToEdit = false`
      );
      if (injected !== swift) {
        swift = injected;
        swiftChanged = true;
      }
    }
    if (!swift.includes('AVAudioSession.sharedInstance().setCategory(.ambient')) {
      const audioConfigCode = `        do {\n            try AVAudioSession.sharedInstance().setCategory(.ambient, mode: .default, options: [.mixWithOthers])\n            try AVAudioSession.sharedInstance().setActive(true)\n        } catch {\n            // Ignore audio session errors\n        }`;
      const injectedLaunch = swift.replace(
        /(func\s+application\([^\)]*didFinishLaunchingWithOptions[^\)]*\)\s*->\s*Bool\s*\{)/,
        `$1\n${audioConfigCode}`
      );
      if (injectedLaunch !== swift) {
        swift = injectedLaunch;
        swiftChanged = true;
      }
      const injectedActive = swift.replace(
        /(func\s+applicationDidBecomeActive\([^\)]*\)\s*\{)/,
        `$1\n${audioConfigCode}`
      );
      if (injectedActive !== swift) {
        swift = injectedActive;
      }
    }
    if (!swift.includes('override var undoManager')) {
      swift += `\nextension UIWindow {\n    open override var undoManager: UndoManager? {\n        return nil\n    }\n}\n`;
      swiftChanged = true;
    }
    if (swiftChanged && !dryRun) {
      fs.writeFileSync(appDelegatePath, swift, 'utf8');
      console.log(' - Patched iOS AppDelegate.swift for .ambient game audio (no Lock Screen player, mutes on exit) & undo suppression');
    }
  }
}

function patchAndroidFullscreen() {
  const stylesPath = path.join(rootDir, 'android', 'app', 'src', 'main', 'res', 'values', 'styles.xml');
  if (fs.existsSync(stylesPath)) {
    let styles = fs.readFileSync(stylesPath, 'utf8');
    let changed = false;
    const ensureStyleItem = (name, value) => {
      if (!styles.includes(`name="${name}"`)) {
        styles = styles.replace(
          /(<style[^>]*name="AppTheme\.NoActionBar"[^>]*>)/,
          `$1\n        <item name="${name}">${value}</item>`
        );
        changed = true;
      }
    };
    ensureStyleItem('android:windowFullscreen', 'true');
    ensureStyleItem('android:windowLayoutInDisplayCutoutMode', 'shortEdges');
    if (changed && !dryRun) {
      fs.writeFileSync(stylesPath, styles, 'utf8');
      console.log(' - Patched Android styles.xml for true fullscreen & notch cutout mode');
    }
  }

  const manifestPath = path.join(rootDir, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
  if (fs.existsSync(manifestPath)) {
    let manifest = fs.readFileSync(manifestPath, 'utf8');
    let mChanged = false;
    if (/android:screenOrientation\s*=\s*"[^"]*"/.test(manifest)) {
      const next = manifest.replace(/android:screenOrientation\s*=\s*"[^"]*"/g, 'android:screenOrientation="sensorLandscape"');
      if (next !== manifest) {
        manifest = next;
        mChanged = true;
      }
    } else if (/<activity\b/.test(manifest)) {
      manifest = manifest.replace(/<activity\b/, '<activity\n            android:screenOrientation="sensorLandscape"');
      mChanged = true;
    }

    const ensureAndroidPermission = (perm) => {
      if (!manifest.includes(perm) && /<application\b/.test(manifest)) {
        manifest = manifest.replace(
          /<application\b/,
          `<uses-permission android:name="${perm}" />\n\n    <application`
        );
        mChanged = true;
      }
    };
    ensureAndroidPermission('android.permission.RECORD_AUDIO');
    ensureAndroidPermission('android.permission.MODIFY_AUDIO_SETTINGS');

    if (mChanged && !dryRun) {
      fs.writeFileSync(manifestPath, manifest, 'utf8');
      console.log(' - Patched AndroidManifest.xml for sensorLandscape orientation + voice chat mic permissions');
    }
  }

  const gradlePath = path.join(rootDir, 'android', 'app', 'build.gradle');
  if (fs.existsSync(gradlePath)) {
    let gradle = fs.readFileSync(gradlePath, 'utf8');
    let gChanged = false;
    const nextCode = gradle.replace(/versionCode\s+\d+/, `versionCode ${APP_BUILD_CODE}`);
    if (nextCode !== gradle) {
      gradle = nextCode;
      gChanged = true;
    }
    const nextName = gradle.replace(/versionName\s+"[^"]*"/, `versionName "${APP_VERSION}"`);
    if (nextName !== gradle) {
      gradle = nextName;
      gChanged = true;
    }
    if (gChanged && !dryRun) {
      fs.writeFileSync(gradlePath, gradle, 'utf8');
      console.log(` - Synced Android build.gradle to versionName "${APP_VERSION}" (versionCode ${APP_BUILD_CODE})`);
    }
  }

  const javaDir = path.join(rootDir, 'android', 'app', 'src', 'main', 'java');
  const mainActivities = findFiles(javaDir, (p) => /MainActivity\.(java|kt)$/.test(p));
  for (const actPath of mainActivities) {
    let src = fs.readFileSync(actPath, 'utf8');
    if (src.includes('WindowInsetsControllerCompat')) continue;

    const isKotlin = actPath.endsWith('.kt');
    if (isKotlin) {
      src = src.replace(
        /(import\s+[^\n]+\n)/,
        `$1import android.os.Bundle\nimport androidx.core.view.WindowCompat\nimport androidx.core.view.WindowInsetsCompat\nimport androidx.core.view.WindowInsetsControllerCompat\n`
      );
      const immersiveBlock = `
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        hideSystemBars()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    private fun hideSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }
`;
      if (src.includes('override fun onCreate')) {
        src = src.replace(/(super\.onCreate\([^)]*\))/, `$1\n        hideSystemBars()`);
        src = src.replace(/\}\s*$/, `${immersiveBlock.replace(/override fun onCreate[\s\S]*?onWindowFocusChanged/, 'override fun onWindowFocusChanged')}\n}`);
      } else {
        src = src.replace(/\}\s*$/, `${immersiveBlock}\n}`);
      }
    } else {
      src = src.replace(
        /(import\s+[^\n]+;\n)/,
        `$1import android.os.Bundle;\nimport androidx.core.view.WindowCompat;\nimport androidx.core.view.WindowInsetsCompat;\nimport androidx.core.view.WindowInsetsControllerCompat;\n`
      );
      const immersiveJava = `
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        hideSystemBars();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            hideSystemBars();
        }
    }

    private void hideSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            controller.hide(WindowInsetsCompat.Type.systemBars());
        }
    }
`;
      if (src.includes('onCreate(')) {
        src = src.replace(/(super\.onCreate\([^)]*\);)/, `$1\n        hideSystemBars();`);
        const helperOnly = immersiveJava.replace(/@Override\s*protected void onCreate[\s\S]*?@Override/, '@Override');
        src = src.replace(/\}\s*$/, `${helperOnly}\n}`);
      } else {
        src = src.replace(/\}\s*$/, `${immersiveJava}\n}`);
      }
    }

    if (!dryRun) {
      fs.writeFileSync(actPath, src, 'utf8');
      console.log(` - Patched ${path.basename(actPath)} with Android immersive sticky fullscreen`);
    }
  }
}

function makeCrc32Fn() {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  return (b) => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
}

const calcCrc32 = makeCrc32Fn();

function decodeRgbaPng(pngBuf) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idatParts = [];
  while (offset < pngBuf.length) {
    const len = pngBuf.readUInt32BE(offset);
    const type = pngBuf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = pngBuf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + len;
  }
  if (!width || !height || (colorType !== 6 && colorType !== 2)) return null;

  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const bpp = colorType === 6 ? 4 : 3;
  const srcStride = width * bpp;
  const decoded = Buffer.alloc(height * srcStride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  for (let y = 0; y < height; y++) {
    const filterType = raw[y * (srcStride + 1)];
    const rowIn = y * (srcStride + 1) + 1;
    const rowOut = y * srcStride;
    for (let x = 0; x < srcStride; x++) {
      const filt = raw[rowIn + x];
      const a = x >= bpp ? decoded[rowOut + x - bpp] : 0;
      const b = y > 0 ? decoded[(y - 1) * srcStride + x] : 0;
      const c = (x >= bpp && y > 0) ? decoded[(y - 1) * srcStride + x - bpp] : 0;
      let val = filt;
      if (filterType === 1) val = filt + a;
      else if (filterType === 2) val = filt + b;
      else if (filterType === 3) val = filt + ((a + b) >> 1);
      else if (filterType === 4) val = filt + paeth(a, b, c);
      else if (filterType !== 0) return null;
      decoded[rowOut + x] = val & 0xff;
    }
  }

  if (colorType === 6) {
    return { width, height, rgba: decoded };
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < decoded.length; i += 3, j += 4) {
    rgba[j] = decoded[i];
    rgba[j + 1] = decoded[i + 1];
    rgba[j + 2] = decoded[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

function encodeRgbaPng(width, height, rgba) {
  const bpp = 4;
  const stride = width * bpp;
  const outRaw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const dstRow = y * (stride + 1);
    outRaw[dstRow] = 0;
    rgba.copy(outRaw, dstRow + 1, y * stride, (y + 1) * stride);
  }
  const makeChunk = (t, d) => {
    const tb = Buffer.from(t, 'ascii');
    const lb = Buffer.alloc(4);
    lb.writeUInt32BE(d.length, 0);
    const cb = Buffer.alloc(4);
    cb.writeUInt32BE(calcCrc32(Buffer.concat([tb, d])), 0);
    return Buffer.concat([lb, tb, d, cb]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const compressed = zlib.deflateSync(outRaw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

function encodeOpaqueRgbPng(width, height, rgba) {
  const stride = width * 3;
  const outRaw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const dstRow = y * (stride + 1);
    outRaw[dstRow] = 0;
    for (let x = 0; x < width; x++) {
      const sp = (y * width + x) * 4;
      const dp = dstRow + 1 + x * 3;
      outRaw[dp] = rgba[sp];
      outRaw[dp + 1] = rgba[sp + 1];
      outRaw[dp + 2] = rgba[sp + 2];
    }
  }
  const makeChunk = (t, d) => {
    const tb = Buffer.from(t, 'ascii');
    const lb = Buffer.alloc(4);
    lb.writeUInt32BE(d.length, 0);
    const cb = Buffer.alloc(4);
    cb.writeUInt32BE(calcCrc32(Buffer.concat([tb, d])), 0);
    return Buffer.concat([lb, tb, d, cb]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB (no alpha — required by Apple AppIcon spec)
  const compressed = zlib.deflateSync(outRaw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

function resizePng(pngBuf, targetW, targetH, opaqueRgb = false) {
  try {
    const parsed = decodeRgbaPng(pngBuf);
    if (!parsed) return pngBuf;
    const { width: srcW, height: srcH, rgba: src } = parsed;
    if (srcW === targetW && srcH === targetH) {
      return opaqueRgb ? encodeOpaqueRgbPng(targetW, targetH, src) : encodeRgbaPng(targetW, targetH, src);
    }
    const dst = Buffer.alloc(targetW * targetH * 4);
    const scaleX = srcW / targetW;
    const scaleY = srcH / targetH;
    for (let dy = 0; dy < targetH; dy++) {
      const fy = (dy + 0.5) * scaleY - 0.5;
      const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(fy)));
      const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
      const wy = Math.max(0, Math.min(1, fy - y0));
      for (let dx = 0; dx < targetW; dx++) {
        const fx = (dx + 0.5) * scaleX - 0.5;
        const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(fx)));
        const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
        const wx = Math.max(0, Math.min(1, fx - x0));
        const i00 = (y0 * srcW + x0) * 4;
        const i10 = (y0 * srcW + x1) * 4;
        const i01 = (y1 * srcW + x0) * 4;
        const i11 = (y1 * srcW + x1) * 4;
        const w00 = (1 - wx) * (1 - wy);
        const w10 = wx * (1 - wy);
        const w01 = (1 - wx) * wy;
        const w11 = wx * wy;
        const dp = (dy * targetW + dx) * 4;
        dst[dp] = Math.round(src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11);
        dst[dp + 1] = Math.round(src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11);
        dst[dp + 2] = Math.round(src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11);
        dst[dp + 3] = Math.round(src[i00 + 3] * w00 + src[i10 + 3] * w10 + src[i01 + 3] * w01 + src[i11 + 3] * w11);
      }
    }
    return opaqueRgb ? encodeOpaqueRgbPng(targetW, targetH, dst) : encodeRgbaPng(targetW, targetH, dst);
  } catch {
    return pngBuf;
  }
}

function buildCenteredSplashPng(pngBuf, targetW, targetH, logoScale = 0.28, bg = [5, 8, 17]) {
  try {
    const parsed = decodeRgbaPng(pngBuf);
    if (!parsed) return pngBuf;
    const { width: srcW, height: srcH, rgba: src } = parsed;
    const dst = Buffer.alloc(targetW * targetH * 4);
    for (let i = 0; i < dst.length; i += 4) {
      dst[i] = bg[0];
      dst[i + 1] = bg[1];
      dst[i + 2] = bg[2];
      dst[i + 3] = 255;
    }

    const logoBox = Math.max(48, Math.round(Math.min(targetW, targetH) * logoScale));
    const aspect = srcW / srcH;
    const drawW = aspect >= 1 ? logoBox : Math.round(logoBox * aspect);
    const drawH = aspect >= 1 ? Math.round(logoBox / aspect) : logoBox;
    const offX = Math.floor((targetW - drawW) / 2);
    const offY = Math.floor((targetH - drawH) / 2);

    for (let dy = 0; dy < drawH; dy++) {
      const ty = offY + dy;
      if (ty < 0 || ty >= targetH) continue;
      const fy = ((dy + 0.5) / drawH) * srcH - 0.5;
      const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(fy)));
      const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
      const wy = Math.max(0, Math.min(1, fy - y0));

      for (let dx = 0; dx < drawW; dx++) {
        const tx = offX + dx;
        if (tx < 0 || tx >= targetW) continue;
        const fx = ((dx + 0.5) / drawW) * srcW - 0.5;
        const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(fx)));
        const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
        const wx = Math.max(0, Math.min(1, fx - x0));

        const i00 = (y0 * srcW + x0) * 4;
        const i10 = (y0 * srcW + x1) * 4;
        const i01 = (y1 * srcW + x0) * 4;
        const i11 = (y1 * srcW + x1) * 4;

        const w00 = (1 - wx) * (1 - wy);
        const w10 = wx * (1 - wy);
        const w01 = (1 - wx) * wy;
        const w11 = wx * wy;

        const r = src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11;
        const g = src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11;
        const b = src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11;
        const a = (src[i00 + 3] * w00 + src[i10 + 3] * w10 + src[i01 + 3] * w01 + src[i11 + 3] * w11) / 255;

        const dp = (ty * targetW + tx) * 4;
        dst[dp] = Math.round(r * a + bg[0] * (1 - a));
        dst[dp + 1] = Math.round(g * a + bg[1] * (1 - a));
        dst[dp + 2] = Math.round(b * a + bg[2] * (1 - a));
        dst[dp + 3] = 255;
      }
    }

    return encodeRgbaPng(targetW, targetH, dst);
  } catch {
    return pngBuf;
  }
}

const ANDROID_LOGO_REL = path.join('public', 'assets', 'aistudio', 'CrazyFootball_APK_Image_f5f28293.png');
const IOS_LOGO_REL = path.join('public', 'assets', 'aistudio', 'CrazyFootball_IOS_Image_3ea7f4a0.png');

function patchAndroidAppIcons() {
  const androidLogoPath = path.join(rootDir, ANDROID_LOGO_REL);
  const fallback512 = path.join(rootDir, 'public', 'icon-512.png');
  const sourcePath = fs.existsSync(androidLogoPath) ? androidLogoPath : fallback512;
  const resDir = path.join(rootDir, 'android', 'app', 'src', 'main', 'res');
  if (!fs.existsSync(sourcePath) || !fs.existsSync(resDir) || dryRun) return;

  const sourceBuf = fs.readFileSync(sourcePath);
  const splashLandPng = buildCenteredSplashPng(sourceBuf, 1280, 720, 0.34);
  const splashPortPng = buildCenteredSplashPng(sourceBuf, 720, 1280, 0.34);
  const splashSquarePng = buildCenteredSplashPng(sourceBuf, 1024, 1024, 0.34);
  const fgDrawablePng = buildCenteredSplashPng(sourceBuf, 512, 512, 0.72, [5, 8, 17]);

  const mipmapSizes = {
    'mipmap-mdpi': { launcher: 48, foreground: 108 },
    'mipmap-hdpi': { launcher: 72, foreground: 162 },
    'mipmap-xhdpi': { launcher: 96, foreground: 216 },
    'mipmap-xxhdpi': { launcher: 144, foreground: 324 },
    'mipmap-xxxhdpi': { launcher: 192, foreground: 432 },
  };
  let copied = 0;
  for (const [dirName, dims] of Object.entries(mipmapSizes)) {
    const targetDir = path.join(resDir, dirName);
    if (!fs.existsSync(targetDir)) continue;
    const launcherPng = resizePng(sourceBuf, dims.launcher, dims.launcher, true);
    const foregroundPng = buildCenteredSplashPng(sourceBuf, dims.foreground, dims.foreground, 0.72, [5, 8, 17]);
    fs.writeFileSync(path.join(targetDir, 'ic_launcher.png'), launcherPng);
    fs.writeFileSync(path.join(targetDir, 'ic_launcher_round.png'), launcherPng);
    fs.writeFileSync(path.join(targetDir, 'ic_launcher_foreground.png'), foregroundPng);
    copied += 3;
  }

  // Ensure drawable*/ic_launcher_foreground.png & adaptive icon XMLs never fall back to Capacitor vector
  for (const entry of fs.readdirSync(resDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('drawable')) {
      const subDir = path.join(resDir, entry.name);
      const fgXml = path.join(subDir, 'ic_launcher_foreground.xml');
      if (fs.existsSync(fgXml)) fs.unlinkSync(fgXml);
      const fgPng = path.join(subDir, 'ic_launcher_foreground.png');
      if (fs.existsSync(fgPng) || entry.name === 'drawable') {
        fs.writeFileSync(fgPng, fgDrawablePng);
        copied++;
      }
      const splashPng = path.join(subDir, 'splash.png');
      if (fs.existsSync(splashPng) || entry.name === 'drawable') {
        const splashAsset = entry.name.includes('-land-')
          ? splashLandPng
          : entry.name.includes('-port-')
            ? splashPortPng
            : splashSquarePng;
        fs.writeFileSync(splashPng, splashAsset);
        copied++;
      }
    }
  }

  const anyDpiDir = path.join(resDir, 'mipmap-anydpi-v26');
  fs.mkdirSync(anyDpiDir, { recursive: true });
  const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n    <background android:drawable="@color/ic_launcher_background"/>\n    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>\n</adaptive-icon>\n`;
  fs.writeFileSync(path.join(anyDpiDir, 'ic_launcher.xml'), adaptiveXml, 'utf8');
  fs.writeFileSync(path.join(anyDpiDir, 'ic_launcher_round.xml'), adaptiveXml, 'utf8');

  const valuesDir = path.join(resDir, 'values');
  fs.mkdirSync(valuesDir, { recursive: true });
  const bgPath = path.join(valuesDir, 'ic_launcher_background.xml');
  fs.writeFileSync(
    bgPath,
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#050811</color>\n</resources>\n`,
    'utf8'
  );
  if (copied > 0) {
    console.log(` - Patched Android launcher, adaptive XML & centered splash icons (${copied} assets) from ${path.basename(sourcePath)}`);
  }
}

function patchIosAppIcons() {
  const iosLogoPath = path.join(rootDir, IOS_LOGO_REL);
  const fallback512 = path.join(rootDir, 'public', 'icon-512.png');
  const sourcePath = fs.existsSync(iosLogoPath) ? iosLogoPath : fallback512;
  const appIconDir = path.join(rootDir, 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset');
  if (!fs.existsSync(sourcePath) || !fs.existsSync(appIconDir) || dryRun) return;

  const sourceBuf = fs.readFileSync(sourcePath);
  const png1024 = resizePng(sourceBuf, 1024, 1024, true);
  const splash1024 = buildCenteredSplashPng(sourceBuf, 1024, 1024, 0.34);
  const targetIcon = path.join(appIconDir, 'AppIcon-512@2x.png');
  fs.writeFileSync(targetIcon, png1024);

  const contentsPath = path.join(appIconDir, 'Contents.json');
  fs.writeFileSync(
    contentsPath,
    JSON.stringify(
      {
        images: [
          {
            filename: 'AppIcon-512@2x.png',
            idiom: 'universal',
            platform: 'ios',
            size: '1024x1024'
          }
        ],
        info: {
          author: 'xcode',
          version: 1
        }
      },
      null,
      2
    ),
    'utf8'
  );

  // Overwrite Splash.imageset PNGs with centered CrazyFootball iOS logo on #050811 so splash never overflows or clips
  const splashDir = path.join(rootDir, 'ios', 'App', 'App', 'Assets.xcassets', 'Splash.imageset');
  if (fs.existsSync(splashDir)) {
    for (const fileName of fs.readdirSync(splashDir)) {
      if (fileName.toLowerCase().endsWith('.png')) {
        fs.writeFileSync(path.join(splashDir, fileName), splash1024);
      }
    }
  }

  // Match LaunchScreen.storyboard background to #050811 and enforce scaleAspectFit on Splash imageView
  const storyboardPath = path.join(rootDir, 'ios', 'App', 'App', 'Base.lproj', 'LaunchScreen.storyboard');
  if (fs.existsSync(storyboardPath)) {
    let sb = fs.readFileSync(storyboardPath, 'utf8');
    sb = sb.replace(
      /<color\s+key="backgroundColor"[^>]*\/>/g,
      '<color key="backgroundColor" red="0.02" green="0.031" blue="0.067" alpha="1" colorSpace="custom" customColorSpace="sRGB"/>'
    );
    sb = sb.replace(/contentMode="scaleAspectFill"/g, 'contentMode="scaleAspectFit"');
    if (sb.includes('<imageView') && !sb.includes('contentMode="scaleAspectFit"')) {
      sb = sb.replace(/<imageView\b/, '<imageView contentMode="scaleAspectFit"');
    }
    fs.writeFileSync(storyboardPath, sb, 'utf8');
  }

  console.log(` - Patched iOS AppIcon (1024x1024 RGB), centered Splash.imageset & scaleAspectFit LaunchScreen from ${path.basename(sourcePath)}`);
}

function main() {
  console.log('==============================================');
  console.log(` CrazyFootball v${APP_VERSION} — Mobile Sync Utility`);
  console.log('==============================================');
  console.log(`Target platform(s): ${platform}`);

  const nodeMajor = Number(process.versions.node.split('.')[0] || 0);
  if (nodeMajor < 22 && !dryRun) {
    throw new Error(`Node.js ${process.versions.node} detected. Capacitor 8 CLI requires Node.js >= 22.0.0. Please install Node 22 LTS from https://nodejs.org/.`);
  }

  if (!ensureDirExists('node_modules')) {
    run('npm install');
  }

  if (!skipBuild) {
    run('npm run build');
  } else if (!ensureDirExists('dist') && !dryRun) {
    throw new Error('Missing dist/ directory while --skip-build was passed.');
  }

  const wantAndroid = platform === 'all' || platform === 'android';
  const wantIos = platform === 'all' || platform === 'ios';

  if (wantAndroid) {
    if (!ensureDirExists('android')) {
      run('npx cap add android');
    }
    run('npx cap sync android');
    patchAndroidFullscreen();
    patchAndroidAppIcons();
  }

  if (wantIos) {
    if (!ensureDirExists('ios')) {
      run('npx cap add ios');
    }
    run('npx cap sync ios');
    patchIosFullscreen();
    patchIosAppIcons();
  }

  console.log('\nMobile project sync complete.');
  if (wantAndroid) console.log(' - Android project ready in ./android (immersive fullscreen enabled)');
  if (wantIos) console.log(' - iOS project ready in ./ios (status bar / top clock hidden)');
}

try {
  main();
} catch (err) {
  console.error('\n[build-mobile] Failed:', err instanceof Error ? err.message : err);
  process.exit(1);
}
