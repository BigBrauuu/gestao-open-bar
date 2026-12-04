// Gestão WMix para Windows: abre o app (pasta www) numa janela própria.
const { app, BrowserWindow, shell, protocol, net, Menu } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

// "app://" funciona como um site de verdade (guarda login e dados entre aberturas)
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
const WWW = path.join(__dirname, 'www');

if (!app.requestSingleInstanceLock()) app.quit();   // só uma janela aberta por vez

let win;
function abrirJanela() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 600,
    title: 'Gestão WMix', icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true, backgroundColor: '#0f1420', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false }
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.loadURL('app://wmix/index.html');
  // links externos (ex.: baixar atualização) abrem no navegador do computador
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
}

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    let p = decodeURIComponent(new URL(req.url).pathname);
    if (!p || p === '/') p = '/index.html';
    const arquivo = path.normalize(path.join(WWW, p));
    if (!arquivo.startsWith(WWW)) return new Response('Proibido', { status: 403 });
    return net.fetch(pathToFileURL(arquivo).toString());
  });
  abrirJanela();
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
