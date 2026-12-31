const { app, BrowserWindow, Menu, globalShortcut, ipcMain, protocol, screen, session, shell, systemPreferences } = require('electron');
const fs = require('fs'), path = require('path');

const mac = process.platform === 'darwin';
const UI = path.join(__dirname, 'ui'), HOME = 'app://prompter';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.bin': 'application/octet-stream' };
const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'";
const MIN = [380, 190];

let win = null, floating = false, playing = false;

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => bringBack());
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

// ---------- window position, kept between runs
const file = () => path.join(app.getPath('userData'), 'window.json');
const saved = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return null; } };
let saveT;
const remember = () => { clearTimeout(saveT); saveT = setTimeout(() => { if (win && !win.isDestroyed()) fs.writeFile(file(), JSON.stringify(win.getBounds()), () => {}); }, 400); };
const onScreen = b => b && screen.getAllDisplays().some(({ workArea: a }) => b.x + b.width / 2 > a.x && b.x + b.width / 2 < a.x + a.width && b.y >= a.y - 5 && b.y < a.y + a.height - 60);
function underWebcam() {
  const b = win.getBounds(), a = screen.getDisplayMatching(b).workArea;
  win.setBounds({ ...b, x: Math.round(a.x + (a.width - b.width) / 2), y: a.y });
}
function bringBack() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }

// ---------- floating and shortcuts
function setFloat(on) {
  floating = on;
  win.setAlwaysOnTop(on, 'screen-saver');
  win.setHasShadow(!on);
  if (mac) {
    win.setVisibleOnAllWorkspaces(on, { visibleOnFullScreen: on }); // also above full-screen calls
    app.dock.show(); // the line above can take the app out of the Dock
  }
  shortcuts(); menu();
}
const send = what => win?.webContents.send('do', what);
// Taken from other apps only while they are useful: pause while floating, speed while it is also scrolling.
function shortcuts() {
  globalShortcut.unregisterAll();
  if (!floating || !win?.isVisible()) return;
  globalShortcut.register('CommandOrControl+.', () => send('toggle'));
  if (playing) {
    globalShortcut.register('CommandOrControl+Up', () => send('faster'));
    globalShortcut.register('CommandOrControl+Down', () => send('slower'));
  }
}
function menu() {
  const shown = (label, accelerator, what) => ({ label, accelerator, registerAccelerator: false, click: () => send(what) }); // the page or the system-wide shortcut handles the key
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [{ label: 'Edit Script', accelerator: 'CmdOrCtrl+E', click: () => send('edit') }, { type: 'separator' }, { label: 'Close', accelerator: 'CmdOrCtrl+W', click: () => win?.close() }] },
    { role: 'editMenu' },
    { label: 'Prompter', submenu: [
      shown('Pause or Resume', 'CmdOrCtrl+.', 'toggle'), shown('Faster', 'CmdOrCtrl+Up', 'faster'), shown('Slower', 'CmdOrCtrl+Down', 'slower'),
      { label: 'Back to the Top', click: () => send('top') }, { type: 'separator' },
      { label: 'Float on Top', type: 'checkbox', checked: floating, accelerator: 'CmdOrCtrl+T', click: () => send('float') },
      { label: 'Move Under Webcam', click: underWebcam }
    ] }
  ]));
}

function open() {
  const b = saved(), ok = onScreen(b);
  win = new BrowserWindow({
    width: 720, height: 300, ...(ok ? b : {}), minWidth: MIN[0], minHeight: MIN[1],
    title: 'Teleprompter', frame: false, transparent: true, backgroundColor: '#00000000', resizable: true, maximizable: false, fullscreenable: false, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
  });
  if (!ok) underWebcam();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.once('ready-to-show', () => win.show());
  for (const e of ['move', 'resize']) win.on(e, remember);
  for (const e of ['show', 'hide']) win.on(e, shortcuts);
  win.on('closed', () => { win = null; });
  win.loadURL(HOME + '/index.html');
}

app.whenReady().then(() => {
  protocol.handle('app', async req => {
    const f = path.normalize(path.join(UI, decodeURIComponent(new URL(req.url).pathname)));
    if (!f.startsWith(UI + path.sep)) return new Response('', { status: 403 });
    try { const data = await fs.promises.readFile(f); return new Response(data, { headers: { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Content-Length': String(data.length), 'Content-Security-Policy': CSP } }); }
    catch { return new Response('', { status: 404 }); }
  });
  const s = session.defaultSession, ours = url => String(url || '').startsWith(HOME);
  // Offline by design: anything that is not part of the app itself is refused.
  s.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(app|data|blob|devtools):/.test(d.url) }));
  s.setPermissionRequestHandler((wc, what, done, d) => done(what === 'media' && ours(d.requestingUrl) && !(d.mediaTypes || []).includes('video')));
  s.setPermissionCheckHandler((wc, what, origin) => what === 'media' && ours(origin));

  ipcMain.on('close', () => win?.close());
  ipcMain.on('hide', () => mac ? app.hide() : win?.minimize());
  ipcMain.on('snap', () => win && underWebcam());
  ipcMain.on('float', (_, on) => win && setFloat(on === true));
  ipcMain.on('playing', (_, on) => { playing = on === true; shortcuts(); });
  ipcMain.on('size', (_, w, h) => { if (!win) return; const b = win.getBounds(), n = (v, now, min) => Number.isFinite(v) ? Math.max(min, Math.round(v)) : now; win.setBounds({ ...b, width: n(w, b.width, MIN[0]), height: n(h, b.height, MIN[1]) }); });
  ipcMain.handle('mic', async () => !mac || systemPreferences.getMediaAccessStatus('microphone') === 'granted' || systemPreferences.askForMediaAccess('microphone'));
  ipcMain.on('mic-settings', () => mac && shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'));
  menu(); open();
});
app.on('activate', () => win ? bringBack() : app.isReady() && open());
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => globalShortcut.unregisterAll());
