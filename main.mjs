import { app, BrowserWindow, Menu, Tray, globalShortcut, ipcMain, nativeImage, safeStorage, screen, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createMusicService } from './qq-service.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const test = process.argv.find(v => ['--selftest', '--smoke', '--uitest', '--layoutdebug'].includes(v));
const dataRoot = path.join(root, 'data');
fs.mkdirSync(dataRoot, { recursive: true });
const testsRoot = path.join(root, '.cache', 'test-profiles');
if (test) fs.mkdirSync(testsRoot, { recursive: true });
const profile = test ? fs.mkdtempSync(path.join(testsRoot, 'session-')) : path.join(dataRoot, 'profile');
fs.mkdirSync(profile, { recursive: true });
app.setName('QQ 音乐像素播放器');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const crashes = path.join(profile, 'crashes');
fs.mkdirSync(crashes, { recursive: true });
app.setPath('crashDumps', crashes);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-http-cache');

const stateFile = path.join(profile, 'window.json');
const accountFile = path.join(profile, 'account.bin');
const page = path.join(root, 'index.html');
let win;
let tray;
let music;
let stateTimer;
let state = { expanded: false, pinned: false };
try { Object.assign(state, JSON.parse(fs.readFileSync(stateFile, 'utf8'))); } catch {}
const media = (cmd) => win?.webContents.send('player:command', cmd);
function writeAtomic(file, data) {
  const tmp = file + '.new';
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
const account = {
  loadCredentials() {
    if (!fs.existsSync(accountFile)) return null;
    try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(accountFile))); }
    catch { return null; }
  },
  saveCredentials(value) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 无法安全保存登录状态');
    writeAtomic(accountFile, safeStorage.encryptString(JSON.stringify(value)));
  },
  clearCredentials() { fs.rmSync(accountFile, { force: true }); }
};

function positionForSize(width, height) {
  const hasPosition = Number.isInteger(state.x) && Number.isInteger(state.y);
  const display = hasPosition
    ? screen.getDisplayMatching({ x: state.x, y: state.y, width, height })
    : screen.getPrimaryDisplay();
  const area = display.workArea;
  const x = hasPosition ? state.x : area.x + area.width - width - 32;
  const y = hasPosition ? state.y : area.y + Math.round((area.height - height) / 2);
  return {
    x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - height))
  };
}
function persist() {
  if (!win || win.isDestroyed()) return;
  const { x, y } = win.getNormalBounds();
  const [width, height] = win.getContentSize();
  Object.assign(state, { x, y, width, height });
  writeAtomic(stateFile, JSON.stringify(state));
}
function show() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function openClient() {
  const paths = [
    'D:/Software/QQMusic/QQMusic.exe',
    ...['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA'].flatMap(key =>
      process.env[key] ? ['Tencent/QQMusic/QQMusic.exe', 'QQMusic/QQMusic.exe'].map(p => path.join(process.env[key], p)) : [])
  ];
  const client = paths.find(p => fs.existsSync(p));
  if (!client) throw new Error('没有找到 QQ 音乐客户端');
  return new Promise((resolve, reject) => {
    const child = spawn(client, [], { cwd: path.dirname(client), detached: true, stdio: 'ignore' });
    child.once('error', () => reject(new Error('打开 QQ 音乐失败')));
    child.once('spawn', () => { child.unref(); resolve(true); });
  });
}
function setPlayerSize(width, height) {
  // Fractional Windows display scaling can round native bounds up by one DIP.
  let targetWidth = width, targetHeight = height;
  for (let attempt = 0; attempt < 3; attempt++) {
    win.setContentSize(targetWidth, targetHeight);
    const [actualWidth, actualHeight] = win.getContentSize();
    if (actualWidth === width && actualHeight === height) return;
    targetWidth += width - actualWidth;
    targetHeight += height - actualHeight;
  }
}
function windowCommand({ command, value }) {
  switch (command) {
    case 'expand': {
      const expanded = Boolean(value);
      state.expanded = expanded;
      const [width, height] = expanded ? [380, 590] : [320, 176];
      const [x, y] = win.getPosition();
      Object.assign(state, { x, y });
      const pos = positionForSize(width, height);
      win.setPosition(pos.x, pos.y);
      setPlayerSize(width, height);
      persist();
      return expanded;
    }
    case 'pin':
      state.pinned = Boolean(value);
      win.setAlwaysOnTop(state.pinned, 'floating');
      persist();
      return state.pinned;
    case 'minimize': win.minimize(); return true;
    case 'quit': setImmediate(() => app.quit()); return true;
    case 'client': return openClient();
    default: throw new Error('未知窗口操作');
  }
}

function makeTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(root, 'player.ico')));
  tray.setToolTip('QQ 音乐像素播放器');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示 / 隐藏', click: () => win.isVisible() && !win.isMinimized() ? win.hide() : show() },
    { type: 'separator' },
    { label: '播放 / 暂停', click: () => media('toggle') },
    { label: '上一首', click: () => media('prev') },
    { label: '下一首', click: () => media('next') },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() }
  ]));
  tray.on('click', () => win.isVisible() && !win.isMinimized() ? win.hide() : show());
  for (const [key, fallback, command] of [
    ['MediaPlayPause', 'Control+Shift+Space', 'toggle'],
    ['MediaPreviousTrack', 'Control+Shift+Left', 'prev'],
    ['MediaNextTrack', 'Control+Shift+Right', 'next']
  ]) {
    if (!globalShortcut.register(key, () => media(command))) globalShortcut.register(fallback, () => media(command));
  }
}

const actions = new Set(['status', 'qr', 'poll', 'logout', 'search', 'playlists', 'tracks', 'recommend', 'lyric', 'stream', 'cover']);
async function start() {
  Menu.setApplicationMenu(null);
  app.setAppUserModelId('QQMusic.PixelPlayer.Local');
  const tests = test ? await import('./checks.mjs') : null;
  const visualTest = test === '--uitest' || test === '--layoutdebug';
  music = visualTest ? await tests.fixture() : await createMusicService(account);
  const area = screen.getPrimaryDisplay().workArea;
  const fit = (saved, standard, minimum, limit) => Number.isInteger(saved)
    ? Math.min(limit, Math.max(minimum, saved)) : standard;
  const width = fit(state.width, state.expanded ? 380 : 320, 300, area.width);
  const height = fit(state.height, state.expanded ? 590 : 176, 174, area.height);
  win = new BrowserWindow({
    ...positionForSize(width, height), width, height,
    minWidth: 300, minHeight: 174, resizable: true, thickFrame: false, maximizable: false,
    show: false, frame: false, useContentSize: true, autoHideMenuBar: true,
    icon: path.join(root, 'player.ico'), title: 'QQ 音乐像素播放器', backgroundColor: '#15251f',
    alwaysOnTop: !!state.pinned,
    webPreferences: {
      preload: path.join(root, 'preload.cjs'), contextIsolation: true, sandbox: true,
      nodeIntegration: false, backgroundThrottling: false, spellcheck: false
    }
  });
  setPlayerSize(width, height);
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('will-attach-webview', e => e.preventDefault());
  ipcMain.handle('player:call', async (event, action, arg) => {
    try {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('请求来源无效');
      let data;
      if (action === 'settings') data = { expanded: !!state.expanded, pinned: !!state.pinned, testMode: !!test };
      else if (action === 'window') data = await windowCommand(arg ?? {});
      else if (actions.has(action)) data = await music.call(action, arg ?? {});
      else throw new Error('未知操作');
      return { ok: true, data };
    } catch (error) {
      const message = String(error.message || '');
      return { ok: false, code: String(error.code || 'FAILED'), message: /[\u4e00-\u9fff]/.test(message) && !/https?:|cookie|token|uin=/i.test(message) ? message.slice(0, 100) : '请求失败，请稍后重试' };
    }
  });
  const saveSoon = () => { clearTimeout(stateTimer); stateTimer = setTimeout(persist, 250); };
  win.on('move', saveSoon);
  win.on('resize', saveSoon);
  win.on('close', persist);
  if (!test) makeTray();
  const errors = [];
  if (test) win.webContents.on('console-message', (_event, details) => {
    if (details?.level === 'error') errors.push('renderer-error');
  });
  await win.loadFile(page);
  if (!test) { show(); return; }
  const result = await tests.run(test, { win, music, errors, root, account });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  const reportDir = path.join(root, 'checks');
  fs.mkdirSync(reportDir, { recursive: true });
  writeAtomic(path.join(reportDir, test.slice(2) + '.json'), JSON.stringify(result, null, 2));
  app.exit(result.ok ? 0 : 1);
}

if (test || app.requestSingleInstanceLock()) {
  app.on('second-instance', show);
  app.whenReady().then(start).catch(err => {
    const code = /^[A-Z0-9_]+$/.test(err.code || '') ? err.code : 'START_FAILED';
    console.error('启动或验证失败', code, String(err.message).replace(/https?:\/\/\S+/g, '[地址]').slice(0, 180));
    app.exit(1);
  });
} else app.quit();
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  clearTimeout(stateTimer);
  globalShortcut.unregisterAll();
  tray?.destroy();
  music?.close();
});
