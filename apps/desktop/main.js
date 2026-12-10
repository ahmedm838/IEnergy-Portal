// iEnergy Portal — desktop app.
//
// A window onto the live portal, nothing more. Every page, form, print and
// rule comes from https://portal.ienergyegypt.com exactly as in the browser,
// so a deploy to cPanel reaches the desktop app the moment it is live; the
// app itself only needs rebuilding if this file changes.

const { app, BrowserWindow, Menu, shell, dialog, session } = require('electron');
const path = require('path');
const fs = require('fs');

const PORTAL_URL = 'https://portal.ienergyegypt.com/';
const PORTAL_HOSTS = ['portal.ienergyegypt.com', 'www.portal.ienergyegypt.com'];
const ICON = path.join(__dirname, 'build', 'icon.png');

// Pages that stay inside the app. Everything else (WhatsApp, e-mail, ETA,
// any other site) opens in the computer's own browser or app.
function isInApp(url) {
  if (!url || url === 'about:blank' || url.startsWith('blob:') || url.startsWith('data:')) return true;
  try {
    const u = new URL(url);
    if (u.protocol === 'file:') return true;
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    return PORTAL_HOSTS.includes(u.hostname) || u.hostname.endsWith('.supabase.co');
  } catch {
    return false;
  }
}

function openOutside(url) {
  try {
    const p = new URL(url).protocol;
    if (['https:', 'http:', 'mailto:', 'tel:', 'whatsapp:'].includes(p)) shell.openExternal(url);
  } catch { /* ignore malformed links */ }
}

// ---- window size and position, remembered between runs -------------------
const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');
function loadState() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return { width: 1366, height: 860 }; }
}
function saveState(win) {
  try {
    const b = win.getNormalBounds();
    fs.writeFileSync(stateFile(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
  } catch { /* not important */ }
}

const webPreferences = {
  preload: path.join(__dirname, 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  plugins: true,          // built-in PDF viewer for invoice and form PDFs
  spellcheck: false,
};

let mainWindow;

function createMainWindow() {
  const s = loadState();
  mainWindow = new BrowserWindow({
    x: s.x, y: s.y, width: s.width || 1366, height: s.height || 860,
    minWidth: 360, minHeight: 500,
    title: 'iEnergy Portal',
    icon: ICON,
    show: false,
    autoHideMenuBar: true,   // press Alt to show the menu
    backgroundColor: '#ffffff',
    webPreferences,
  });
  if (s.maximized) mainWindow.maximize();
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', () => saveState(mainWindow));

  // No connection: show a friendly page with a Retry button instead of a blank window.
  mainWindow.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = navigation aborted, not a failure
    mainWindow.loadFile(path.join(__dirname, 'offline.html'), { query: { url: url || PORTAL_URL } });
  });

  mainWindow.loadURL(PORTAL_URL);
}

// Rules applied to every window and tab the portal opens.
app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (!isInApp(url)) { openOutside(url); return { action: 'deny' }; }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 1200, height: 850, icon: ICON, autoHideMenuBar: true,
        title: 'iEnergy Portal', webPreferences,
      },
    };
  });
  contents.on('will-navigate', (e, url) => {
    if (!isInApp(url)) { e.preventDefault(); openOutside(url); }
  });
  contents.on('context-menu', (_ev, p) => {
    const items = [];
    if (p.linkURL && !p.linkURL.startsWith('javascript:')) {
      items.push({ label: 'Open link in browser', click: () => openOutside(p.linkURL) });
      items.push({ type: 'separator' });
    }
    if (p.isEditable) {
      items.push({ role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
    } else if (p.selectionText && p.selectionText.trim()) {
      items.push({ role: 'copy' });
    } else {
      items.push(
        { label: 'Back', enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() },
        { label: 'Forward', enabled: contents.navigationHistory.canGoForward(), click: () => contents.navigationHistory.goForward() },
        { label: 'Reload', click: () => contents.reload() },
        { type: 'separator' },
        { label: 'Print…', click: () => contents.executeJavaScript('window.print()') },
      );
    }
    Menu.buildFromTemplate(items).popup();
  });
});

function buildMenu() {
  const nav = (fn) => (_m, win) => { if (win) fn(win.webContents); };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: 'Portal',
      submenu: [
        { label: 'Home', accelerator: 'CmdOrCtrl+H', click: nav((w) => w.loadURL(PORTAL_URL)) },
        { label: 'Back', accelerator: 'Alt+Left', click: nav((w) => w.navigationHistory.canGoBack() && w.navigationHistory.goBack()) },
        { label: 'Forward', accelerator: 'Alt+Right', click: nav((w) => w.navigationHistory.canGoForward() && w.navigationHistory.goForward()) },
        { label: 'Reload', accelerator: 'F5', click: nav((w) => w.reload()) },
        { label: 'Reload (clear cache)', accelerator: 'CmdOrCtrl+F5', click: nav((w) => w.reloadIgnoringCache()) },
        { type: 'separator' },
        { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: nav((w) => w.executeJavaScript('window.print()')) },
        { label: 'Open this page in browser', click: nav((w) => openOutside(w.getURL())) },
        { type: 'separator' },
        { label: 'Sign out of the app (clear saved data)', click: async (_m, win) => {
            const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Clear', 'Cancel'], cancelId: 1,
              message: 'Clear the saved login and cached pages?' });
            if (r.response === 0) { await session.defaultSession.clearStorageData(); await session.defaultSession.clearCache(); win.webContents.loadURL(PORTAL_URL); }
          } },
        { type: 'separator' },
        { role: process.platform === 'darwin' ? 'close' : 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'zoomIn', accelerator: 'CmdOrCtrl+=' }, { role: 'zoomOut' }, { role: 'resetZoom' },
        { type: 'separator' }, { role: 'togglefullscreen' },
        { type: 'separator' }, { role: 'toggleDevTools', accelerator: 'CmdOrCtrl+Shift+I' },
      ],
    },
    {
      label: 'Help',
      submenu: [{ label: `iEnergy Portal ${app.getVersion()}`, enabled: false }],
    },
  ]));
}

// One copy of the app at a time: a second click on the icon brings the open one forward.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(() => {
    app.setAppUserModelId('com.ienergyegypt.portal');
    buildMenu();
    createMainWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createMainWindow(); });
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
