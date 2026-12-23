const { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Tools } = require('./tools');
const { Jobs } = require('./jobs');

const PAGE = path.join(__dirname, '..', 'renderer', 'index.html');
let win;
let jobs;
let settings = {};

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const outDir = () => (settings.outDir && fs.existsSync(settings.outDir) ? settings.outDir : app.getPath('downloads'));
const emit = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };

function saveSettings(change) {
  settings = { ...settings, ...change };
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}

const lang = () => settings.lang || (app.getLocale().startsWith('pt') ? 'pt' : 'en');

function createWindow() {
  win = new BrowserWindow({
    width: 940, height: 720, minWidth: 560, minHeight: 480,
    show: false,
    title: 'Puxa',
    backgroundColor: '#2146d0',
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 16, y: 13 },
    titleBarOverlay: process.platform === 'darwin' ? false : { color: '#2146d0', symbolColor: '#ffffff', height: 40 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (!jobs.busy()) return;
    const pt = lang() === 'pt';
    const answer = dialog.showMessageBoxSync(win, {
      type: 'question', noLink: true, defaultId: 0, cancelId: 0,
      message: pt ? 'Ainda há itens em andamento.' : 'Some items are still running.',
      buttons: pt ? ['Continuar aqui', 'Parar e sair'] : ['Keep going', 'Stop and quit'],
    });
    if (answer === 0) e.preventDefault();
  });
  win.loadFile(PAGE);
}

function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (event.sender !== win?.webContents) throw new Error('unexpected sender');
    return fn(...args);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    try { settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { /* defaults */ }
    // Short on purpose: yt-dlp and sharp fail on Windows paths over 260 characters.
    // Elsewhere the temporary folder is shared between users, so Puxa keeps to its own.
    const tempDir = path.join(app.getPath(process.platform === 'win32' ? 'temp' : 'userData'), 'puxa-work');
    fs.rmSync(tempDir, { recursive: true, force: true }); // leftovers from a crash
    const tools = new Tools(path.join(app.getPath('userData'), 'tools'), (s) => emit('tool', s));
    jobs = new Jobs({ tools, tempDir, getOutDir: outDir, emit });

    handle('state', () => ({ lang: lang(), outDir: outDir(), dark: nativeTheme.shouldUseDarkColors, version: app.getVersion() }));
    handle('add-text', (text) => jobs.addText(String(text)));
    handle('add-files', (files) => jobs.addFiles(files.map(String)));
    handle('pick-files', async () => {
      const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
      return r.canceled ? 0 : jobs.addFiles(r.filePaths);
    });
    handle('pick-folder', async () => {
      const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: outDir() });
      if (!r.canceled) saveSettings({ outDir: r.filePaths[0] });
      return outDir();
    });
    handle('set-lang', (l) => saveSettings({ lang: l === 'pt' ? 'pt' : 'en' }));
    handle('start', (id, choice, range) => jobs.start(id, choice, range));
    handle('cancel', (id) => jobs.cancel(id));
    handle('remove', (id) => jobs.remove(id));
    handle('reveal', (id) => { const f = jobs.output(id); if (f) shell.showItemInFolder(f); });
    createWindow();
  });
  app.on('before-quit', () => jobs?.stopAll());
  app.on('window-all-closed', () => { jobs?.stopAll(); app.quit(); });
}
