#!/usr/bin/env node
// Builds the lightweight Rust + WebView2 floating host for Windows and copies it into desktop/.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  console.error('build:desktop-win is only supported on Windows.');
  process.exit(1);
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_DIR = join(ROOT, 'desktop-webview2');
const BUILT = join(CRATE_DIR, 'target', 'release', 'hagemi-desktop.exe');
const DEST = join(ROOT, 'desktop', 'hagemi-desktop.exe');

execFileSync('cargo', ['build', '--release'], { cwd: CRATE_DIR, stdio: 'inherit' });
if (!existsSync(BUILT)) {
  console.error(`Expected binary not found at ${BUILT}`);
  process.exit(1);
}
copyFileSync(BUILT, DEST);
const mb = (statSync(DEST).size / (1024 * 1024)).toFixed(2);
console.log(`Built ${DEST} (${mb} MB)`);
