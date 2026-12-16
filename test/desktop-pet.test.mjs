import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RendererBridge } from '../sidecars/pet/lib/cdp.mjs';
import { DesktopPet, desktopEnvironment, setupCommand } from '../sidecars/pet/lib/desktop-pet.mjs';
import { archiveName, electronVersion, executableIn, findElectron, findNativeHost, installElectron, parseChecksums } from '../sidecars/pet/lib/electron-setup.mjs';

const VERSION = electronVersion();

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'hagemi-desktop-'));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}
function unpack(runtimeDir, folder, platform = 'win32') {
  const executable = executableIn(join(runtimeDir, folder), platform);
  mkdirSync(join(executable, '..'), { recursive: true });
  writeFileSync(executable, '');
  return executable;
}

test('the desktop app pins one exact Electron version, matching the setup archive names', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(archiveName(VERSION, 'win32', 'x64'), `electron-v${VERSION}-win32-x64.zip`);
  assert.equal(archiveName(VERSION, 'darwin', 'arm64'), `electron-v${VERSION}-darwin-arm64.zip`);
  assert.throws(() => archiveName(VERSION, 'aix', 'x64'));
});

test('checksums are read from SHASUMS256.txt, with or without the binary marker', () => {
  const a = 'a'.repeat(64), b = 'B'.repeat(64);
  const sums = parseChecksums(`${a} *electron-v1.2.3-win32-x64.zip\r\n${b}  electron-v1.2.3-linux-x64.zip\nnot a line\n`);
  assert.equal(sums.get('electron-v1.2.3-win32-x64.zip'), a);
  assert.equal(sums.get('electron-v1.2.3-linux-x64.zip'), 'b'.repeat(64));
  assert.equal(sums.size, 2);
});

test('findElectron prefers an override, then the pinned version, then any other, then npm', () => {
  const { dir, done } = scratch();
  try {
    const runtimeDir = join(dir, 'runtime'), appDir = join(dir, 'app');
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, 'package.json'), JSON.stringify({ devDependencies: { electron: VERSION } }));
    const find = (env = {}) => findElectron({ runtimeDir, appDir, env, platform: 'win32', arch: 'x64' });
    assert.equal(find(), null, 'nothing installed');

    const npm = unpack(join(appDir, 'node_modules', 'electron'), 'dist');
    assert.equal(find(), npm, "a developer's npm install is the last resort");

    const older = unpack(runtimeDir, 'electron-v1.0.0-win32-x64');
    assert.equal(find(), older);
    unpack(runtimeDir, `electron-v${VERSION}-win32-x64.partial`);
    assert.equal(find(), older, 'half-unpacked folders are skipped');
    const pinned = unpack(runtimeDir, `electron-v${VERSION}-win32-x64`);
    assert.equal(find(), pinned);

    const override = join(dir, 'custom.exe');
    writeFileSync(override, '');
    assert.equal(find({ HAGEMI_ELECTRON: override }), override);
    assert.equal(find({ HAGEMI_ELECTRON: join(dir, 'missing.exe') }), pinned, 'a missing override is ignored');
  } finally { done(); }
});

test("Electron gets the desktop session but none of the host's Electron, Node or Hagemi switches", () => {
  const env = desktopEnvironment({
    PATH: '/bin', DISPLAY: ':0', HOME: '/home/me',
    ELECTRON_RUN_AS_NODE: '1', ANTIGRAVITY_TOKEN: 'secret', NODE_OPTIONS: '--inspect', NODE_CHANNEL_FD: '3', HAGEMI_ELECTRON: '/x',
  }, { HAGEMI_PANEL_PORT: '1234' });
  assert.deepEqual(env, { PATH: '/bin', DISPLAY: ':0', HOME: '/home/me', HAGEMI_PANEL_PORT: '1234' });
});

test('the manual setup command quotes paths for the platform shell', () => {
  assert.equal(setupCommand('C:/a b/setup.mjs', 'C:/data dir', 'win32'), 'node "C:/a b/setup.mjs" --dir "C:/data dir"');
  assert.equal(setupCommand("/a/it's.mjs", '/data', 'linux'), `node '/a/it'\\''s.mjs' --dir '/data'`);
});

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('exit', null, 'SIGTERM')); };
  return child;
}
function pet(overrides = {}) {
  const settings = { desktopFloat: true, desktopDisplay: 2 };
  const spawned = [], logs = [];
  let changes = 0, clock = 1000;
  const desktop = new DesktopPet({
    runtimeDir: '/runtime', dataDir: '/data', scriptPath: '/plugin/scripts/setup-desktop.mjs', appDir: '/plugin/desktop',
    getSettings: () => settings, log: line => logs.push(line), onChange: () => { changes++; },
    find: () => '/runtime/electron.exe', platform: 'win32', env: { PATH: '/bin', ELECTRON_RUN_AS_NODE: '1' }, hostPid: 4242, now: () => clock,
    spawnFn: (file, args, options) => { const child = fakeChild(); spawned.push({ file, args, options, child }); return child; },
    ...overrides,
  });
  desktop.port = 5555;
  desktop.token = 'tok';
  return { desktop, settings, spawned, logs, changes: () => changes, tick: ms => { clock += ms; } };
}

test('she starts only when wanted, installed and the panel server is up, with the panel address and host pid', () => {
  const { desktop, settings, spawned } = pet();
  desktop.port = 0;
  desktop.sync();
  assert.equal(spawned.length, 0, 'no panel server yet');
  desktop.port = 5555;
  desktop.sync();
  assert.equal(spawned.length, 1);
  const { file, args, options } = spawned[0];
  assert.equal(file, '/runtime/electron.exe');
  assert.deepEqual(args, ['/plugin/desktop']);
  assert.equal(options.env.HAGEMI_PANEL_PORT, '5555');
  assert.equal(options.env.HAGEMI_PANEL_TOKEN, 'tok');
  assert.equal(options.env.HAGEMI_HOST_PID, '4242');
  assert.equal(options.env.HAGEMI_DESKTOP_DISPLAY, '2');
  assert.equal(options.env.ELECTRON_RUN_AS_NODE, undefined);
  desktop.sync();
  assert.equal(spawned.length, 1, 'one window at a time');

  settings.desktopFloat = false;
  desktop.sync();
  assert.equal(spawned[0].child.killed, true, 'turned off: the window closes');
  const status = desktop.status();
  assert.equal(status.supported, true);
  assert.equal(status.installed, true);
  assert.equal(status.enabled, false);
  assert.match(status.setupCommand, /setup-desktop\.mjs" --dir "\/runtime"/);
});

test('a window that keeps crashing makes her give up and stay in the pane until retried', async () => {
  const { desktop, spawned, tick } = pet();
  desktop.sync();
  for (let i = 0; i < 3; i++) {
    const { child } = spawned.at(-1);
    child.emit('exit', 1, null);
    assert.equal(desktop.child, null);
    tick(1000);
    if (i < 2) desktop.sync();
  }
  assert.equal(desktop.gaveUp, true);
  assert.equal(desktop.status().error, 'crashed');
  assert.equal(desktop.wanted, false);
  desktop.sync();
  assert.equal(spawned.length, 3, 'no more restarts after giving up');
  desktop.retry();
  assert.equal(spawned.length, 4, 'retry starts her again');
  assert.equal(desktop.status().error, '');
  await desktop.stop();
  assert.equal(desktop.child, null);
});

test('crashes spread far apart never add up to giving up', () => {
  const { desktop, spawned, tick } = pet();
  desktop.sync();
  for (let i = 0; i < 5; i++) {
    spawned.at(-1).child.emit('exit', 1, null);
    tick(3 * 60000);
    desktop.sync();
  }
  assert.equal(desktop.gaveUp, false);
  assert.equal(spawned.length, 6);
});

test('setup reports progress, then starts her; a failed setup leaves an error to show', async () => {
  let installed = false;
  const progress = [];
  const { desktop, spawned } = pet({
    find: () => (installed ? '/runtime/electron.exe' : null),
    install: async ({ onProgress }) => { onProgress({ phase: 'download', received: 5, total: 10 }); progress.push(desktop.status().progress); onProgress({ phase: 'unpack' }); installed = true; },
  });
  desktop.sync();
  assert.equal(spawned.length, 0, 'not installed yet');
  const job = desktop.setup();
  assert.equal(desktop.setup(), job, 'one setup at a time');
  assert.equal(desktop.status().installing, true);
  await job;
  assert.deepEqual(progress, [{ phase: 'download', received: 5, total: 10 }]);
  assert.equal(desktop.status().installing, false);
  assert.equal(spawned.length, 1, 'set up means float');

  const failing = pet({ find: () => null, install: async () => { throw new Error('offline'); } });
  await failing.desktop.setup();
  assert.equal(failing.desktop.status().error, 'setup_failed');
  assert.equal(failing.spawned.length, 0);
});

test('when GitHub does not answer, the download goes to the mirror that did, without waiting on GitHub again', async () => {
  const { dir, done } = scratch();
  try {
    const file = archiveName(VERSION, 'win32', 'x64'), fetched = [];
    const fetchFn = async url => {
      fetched.push(url);
      if (url.startsWith('https://github.com/')) throw new Error('connect timeout');
      if (url.endsWith('SHASUMS256.txt')) return new Response(`${'a'.repeat(64)} *${file}
`);
      return new Response('gone', { status: 404 });
    };
    await assert.rejects(installElectron({ runtimeDir: join(dir, 'runtime'), platform: 'win32', arch: 'x64', fetchFn }), /connect timeout/, 'the last error is the last source tried');
    const downloads = fetched.filter(url => url.endsWith('.zip'));
    assert.match(downloads[0], /npmmirror.com/, 'the mirror goes first');
    assert.match(downloads[1], /github.com/, 'GitHub is still a last try');
  } finally { done(); }
});

test('on Windows, a bundled WebView2 native host is preferred over Electron unless overridden', () => {
  const { dir, done } = scratch();
  try {
    const appDir = join(dir, 'desktop');
    mkdirSync(appDir, { recursive: true });
    assert.equal(findNativeHost({ appDir, platform: 'win32' }), null, 'no native binary yet');

    const nativeExe = join(appDir, 'hagemi-desktop.exe');
    writeFileSync(nativeExe, '');
    assert.equal(findNativeHost({ appDir, platform: 'win32' }), nativeExe);
    assert.equal(findNativeHost({ appDir, platform: 'darwin' }), null, 'Windows only');
    assert.equal(findNativeHost({ appDir, platform: 'win32', env: { HAGEMI_DESKTOP_RUNTIME: 'electron' } }), null, 'explicit electron opt-in');
    assert.equal(findNativeHost({ appDir, platform: 'win32', env: { HAGEMI_ELECTRON: 'C:/e.exe' } }), null, 'custom electron override wins');

    const { desktop, spawned } = pet({ appDir, find: () => null });
    assert.equal(desktop.status().installed, true, 'native host alone counts as installed');
    desktop.sync();
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].file, nativeExe);
    assert.deepEqual(spawned[0].args, [], 'native host takes config via env vars only');
    assert.equal(spawned[0].options.env.HAGEMI_PANEL_PORT, '5555');
  } finally { done(); }
});

test('RendererBridge aborts an in-flight tick if paused before attaching or mounting', async () => {
  let resolveTargets, attached = 0, mounted = 0;
  const reported = [];
  const bridge = new RendererBridge({ onWindows: count => reported.push(count) });
  bridge.targets = () => new Promise(resolve => { resolveTargets = resolve; });
  bridge.attach = async () => { attached++; return { close() {} }; };
  bridge.mount = async () => { mounted++; };

  const inFlight = bridge.tick();
  bridge.setPaused(true);
  resolveTargets([{ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/1' }]);
  await inFlight;
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(attached, 0, 'must not attach once paused');
  assert.equal(mounted, 0, 'must not mount once paused');
  assert.equal(bridge.health.state, 'paused');
  assert.deepEqual(reported, [0]);
});

test('RendererBridge removes a pet whose mount finishes after a pause', async () => {
  const url = 'ws://127.0.0.1:9222/devtools/page/1';
  const commands = [];
  let finishAttach, closed = 0;
  const session = {
    url, contextId: 7, closed: false,
    command: async (method, params) => { commands.push({ method, params }); return {}; },
    close() { this.closed = true; closed++; },
  };
  const bridge = new RendererBridge({});
  bridge.targets = async () => [{ webSocketDebuggerUrl: url }];
  const attaching = new Promise(started => {
    bridge.attach = () => { started(); return new Promise(resolve => { finishAttach = resolve; }); };
  });

  const inFlight = bridge.tick();
  await attaching;
  bridge.setPaused(true);
  finishAttach(session);
  await inFlight;
  await new Promise(resolve => setImmediate(resolve));

  assert.ok(commands.some(({ method, params }) => method === 'Runtime.evaluate' && params.contextId === 7 && params.expression.includes('dispose()')), 'she must be disposed in the page, not just disconnected');
  assert.equal(closed, 1);
  assert.equal(bridge.sessions.size, 0);
  assert.equal(bridge.health.state, 'paused');
});
