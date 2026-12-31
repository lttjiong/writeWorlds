import { app, BrowserWindow, Menu, dialog, globalShortcut, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { World } from './lib/world.js';

const here = import.meta.dirname;
const CAPTURE_KEY = 'Alt+Command+N';
if (process.env.WRITEWORLDS_DATA) app.setPath('userData', process.env.WRITEWORLDS_DATA);
if (!app.requestSingleInstanceLock()) app.quit();

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = {}, missing = null, world = null, watcher = null, win = null, captureWin = null, quitting = false, backupProblem = null, fromElsewhere = false;

function loadSettings() { try { settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { settings = {}; } }
function saveSettings(patch) {
  Object.assign(settings, patch);
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}
const send = (name, data) => win?.webContents.send('event', name, data);

function backup() {
  if (!world || !settings.backup || settings.demo) return;
  try { world.backup(settings.backup); backupProblem = null; } catch (e) { backupProblem = e.message; }
}

function openWorld(dir, extra = {}) {
  const next = new World(dir);
  watcher?.close();
  world = next;
  missing = null;
  saveSettings({ world: dir, demo: false, ...extra });
  let timer;
  const look = () => { clearTimeout(timer); timer = setTimeout(() => {
    try { const changed = next.refresh(); if (changed.length && world === next) send('changed', changed); } catch (e) { send('problem', e.message); }
  }, 250); };
  // Changes are also picked up before each save, so the app still works if watching fails.
  try { watcher = fs.watch(dir, { recursive: true }, look); watcher.on('error', () => {}); } catch { watcher = null; }
  backup();
}

// ---- what the page may ask for ----

const worldCalls = new Set(['overview', 'read', 'mentions', 'search', 'create', 'save', 'setThread', 'remove', 'undoRemove',
  'capture', 'fileNote', 'rippleStart', 'rippleCheck', 'history', 'restore']);

const state = () => ({ open: !!world, missing, demo: !!settings.demo, backup: settings.backup ?? null, backupProblem, last: settings.last ?? null });

const appCalls = {
  state,
  remember(last) { saveSettings({ last }); },
  async newWorld() {
    const r = await dialog.showSaveDialog(win, { title: 'New world', message: 'Name your world and choose where its folder goes.', nameFieldLabel: 'World name:', defaultPath: path.join(app.getPath('documents'), 'My world'), buttonLabel: 'Create' });
    if (r.canceled) return state();
    if (fs.existsSync(r.filePath) && (!fs.statSync(r.filePath).isDirectory() || fs.readdirSync(r.filePath).length)) throw new Error('Something with that name is already there. Choose another name, or use Open a folder.');
    openWorld(r.filePath, { last: null });
    return state();
  },
  async openFolder() {
    const r = await dialog.showOpenDialog(win, { message: 'Choose a world folder, or any folder to start one in.', properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Open' });
    if (!r.canceled) openWorld(r.filePaths[0], { last: null });
    return state();
  },
  sample() {
    const dir = path.join(app.getPath('userData'), 'Sample world');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.cpSync(path.join(here, 'sample'), dir, { recursive: true });
    openWorld(dir, { demo: true, last: null });
    return state();
  },
  async chooseBackup() {
    const r = await dialog.showOpenDialog(win, { message: 'Choose where backups go. iCloud Drive or another disk is best.', properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Back up here' });
    if (!r.canceled) {
      if (world && !settings.demo) world.backup(r.filePaths[0]);
      backupProblem = null;
      saveSettings({ backup: r.filePaths[0] });
    }
    return state();
  },
  showFolder() { if (world) shell.openPath(world.dir); },
  // Goes back to the app you were in when the idea came.
  closeCapture() { captureWin?.hide(); if (fromElsewhere) app.hide?.(); },
};

const trusted = e => e.senderFrame?.url.startsWith('file://');
const answer = fn => async (e, name, ...args) => {
  if (!trusted(e)) return { error: 'Not allowed.' };
  try { return { value: await fn(name, args) }; } catch (err) { return { error: err.message }; }
};
ipcMain.handle('world', answer((name, args) => {
  if (!worldCalls.has(name)) throw new Error('Unknown request.');
  if (!world) throw new Error('Open a world first.');
  const value = world[name](...args);
  if (name === 'capture') send('changed', [value?.id]);
  return value;
}));
ipcMain.handle('app', answer((name, args) => {
  if (!Object.hasOwn(appCalls, name)) throw new Error('Unknown request.');
  return appCalls[name](...args);
}));

// ---- windows ----

const web = { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true };
const lockDown = w => {
  w.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  w.webContents.on('will-navigate', e => e.preventDefault());
};

// Asks the page to save what's on screen. True once it has.
function flush() {
  if (!win) return Promise.resolve(true);
  return new Promise(done => {
    const finish = ok => { clearTimeout(timer); ipcMain.removeListener('flushed', on); done(ok); };
    const on = (e, ok) => { if (e.sender === win?.webContents) finish(ok); };
    const timer = setTimeout(() => finish(false), 5000);
    ipcMain.on('flushed', on);
    send('flush');
  });
}

function openWindow() {
  if (win) { win.show(); return; }
  win = new BrowserWindow({ width: 1280, height: 820, minWidth: 760, minHeight: 480, title: 'WriteWorlds', titleBarStyle: 'hiddenInset', show: false, webPreferences: web, ...settings.bounds });
  const w = win;
  lockDown(w);
  w.loadFile(path.join(here, 'ui/index.html'));
  w.once('ready-to-show', () => w.show());
  let closing = false;
  w.on('close', async e => {
    if (closing) return;
    e.preventDefault();
    saveSettings({ bounds: w.getNormalBounds() });
    if (!await flush()) {
      const { response } = await dialog.showMessageBox(w, { type: 'warning', message: 'Your last changes aren’t saved.', detail: 'Go back and copy them somewhere safe, or close and lose them.', buttons: ['Go back', 'Close anyway'], defaultId: 0, cancelId: 0 });
      if (response === 0) { quitting = false; return; }
    }
    closing = true;
    backup();
    w.close();
    if (quitting) app.quit();
  });
  w.on('closed', () => { win = null; });
  w.webContents.on('context-menu', (e, p) => {
    if (!p.isEditable && !p.selectionText) return;
    const items = [];
    if (p.misspelledWord) {
      for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => w.webContents.replaceMisspelling(s) });
      items.push({ label: 'Add to Dictionary', click: () => w.webContents.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: 'separator' });
    }
    if (p.isEditable) items.push({ role: 'cut' });
    items.push({ role: 'copy' });
    if (p.isEditable) items.push({ role: 'paste' }, { role: 'pasteAndMatchStyle' });
    Menu.buildFromTemplate(items).popup({ window: w });
  });
}

function openCapture() {
  if (!captureWin?.isVisible()) fromElsewhere = !BrowserWindow.getFocusedWindow();
  if (!captureWin) {
    captureWin = new BrowserWindow({ width: 520, height: 190, resizable: false, frame: false, alwaysOnTop: true, skipTaskbar: true, fullscreenable: false, show: false, webPreferences: web });
    lockDown(captureWin);
    captureWin.loadFile(path.join(here, 'ui/capture.html'));
    captureWin.on('close', e => { if (!quitting) { e.preventDefault(); captureWin.hide(); } });
    captureWin.webContents.once('did-finish-load', () => captureWin.show());
  } else captureWin.show();
  captureWin.webContents.send('event', 'shown');
}

function menu() {
  const act = (label, accelerator, name) => ({ label, accelerator, click: () => { openWindow(); send('menu', name); } });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { label: 'File', submenu: [
      act('New Chapter', 'CmdOrCtrl+N', 'chapter'), act('New World Entry', 'CmdOrCtrl+Shift+N', 'entry'), act('New Plot Thread', 'CmdOrCtrl+Shift+T', 'thread'),
      { label: 'Capture an Idea', accelerator: CAPTURE_KEY, click: openCapture }, { type: 'separator' },
      act('New World…', undefined, 'newWorld'), act('Open Folder…', 'CmdOrCtrl+O', 'openFolder'),
      { label: 'Show in Finder', click: () => appCalls.showFolder() }, { type: 'separator' },
      act('Choose Backup Folder…', undefined, 'chooseBackup'), { type: 'separator' }, { role: 'close' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      act('Go to Anything', 'CmdOrCtrl+K', 'search'), act('Chapters', 'CmdOrCtrl+1', 'tab-chapter'), act('World', 'CmdOrCtrl+2', 'tab-entry'), act('Threads', 'CmdOrCtrl+3', 'tab-thread'), act('Inbox', 'CmdOrCtrl+4', 'tab-note'),
      { type: 'separator' }, act('Just the Page', 'CmdOrCtrl+\\', 'focus'), { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ]));
}

app.whenReady().then(() => {
  loadSettings();
  // A world on a disk that isn't plugged in must not be recreated empty.
  if (settings.world && !fs.existsSync(settings.world)) missing = settings.world;
  else if (settings.world) { try { openWorld(settings.world, { demo: settings.demo }); } catch { missing = settings.world; } }
  menu();
  globalShortcut.register(CAPTURE_KEY, openCapture);
  openWindow();
  app.on('activate', openWindow);
  app.on('second-instance', openWindow);
});
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
