// Gestão WMix para Windows: abre o app (pasta www) numa janela própria.
const { app, BrowserWindow, shell, protocol, Menu, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

// "app://" funciona como um site de verdade (guarda login e dados entre aberturas)
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
const WWW = path.join(__dirname, 'www');

if (!app.requestSingleInstanceLock()) app.quit();   // só uma janela aberta por vez

// preferências do programa (zoom)
const ARQ_PREF = () => path.join(app.getPath('userData'), 'preferencias.json');
const lerPref = () => { try { return JSON.parse(fs.readFileSync(ARQ_PREF(), 'utf8')); } catch (e) { return {}; } };
const salvarPref = p => { try { fs.writeFileSync(ARQ_PREF(), JSON.stringify(p)); } catch (e) { } };

// backups: Documentos > Gestão WMix > Backups (ficam só os 2 mais recentes)
const PASTA_BACKUP = () => path.join(app.getPath('documents'), 'Gestão WMix', 'Backups');
const MANTER = 2;

let win;
function mudarZoom(passo) {
  if (!win) return;
  let z = win.webContents.getZoomFactor();
  z = passo === 0 ? 1 : Math.min(2, Math.max(0.6, Math.round((z + passo * 0.1) * 10) / 10));
  win.webContents.setZoomFactor(z);
  const p = lerPref(); p.zoom = z; salvarPref(p);
  win.webContents.send('zoom', z);
}
function abrirJanela() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 600,
    title: 'Gestão WMix', icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true, backgroundColor: '#0f1420', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false }
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => { const z = lerPref().zoom; if (z) win.webContents.setZoomFactor(z); win.maximize(); win.show(); });
  win.loadURL('app://wmix/index.html');
  // links externos (ex.: baixar atualização) abrem no navegador do computador
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  // atalhos: F11 tela cheia, Ctrl +/-/0 zoom, F5 recarregar
  win.webContents.on('before-input-event', (e, inp) => {
    if (inp.type !== 'keyDown') return;
    if (inp.key === 'F11') { e.preventDefault(); win.setFullScreen(!win.isFullScreen()); }
    else if (inp.control && (inp.key === '=' || inp.key === '+' || inp.code === 'NumpadAdd')) { e.preventDefault(); mudarZoom(1); }
    else if (inp.control && (inp.key === '-' || inp.code === 'NumpadSubtract')) { e.preventDefault(); mudarZoom(-1); }
    else if (inp.control && (inp.key === '0' || inp.code === 'Numpad0')) { e.preventDefault(); mudarZoom(0); }
    else if (inp.key === 'F5') { e.preventDefault(); win.webContents.reload(); }
    else if (inp.key === 'F12' || (inp.control && inp.shift && inp.key.toLowerCase() === 'i')) { e.preventDefault(); win.webContents.toggleDevTools(); }
  });
}

// ---- funções que o app chama
ipcMain.handle('zoom', (e, passo) => mudarZoom(passo));
ipcMain.handle('telaCheia', () => { if (win) win.setFullScreen(!win.isFullScreen()); });
ipcMain.handle('pdf', async (e, html, nome) => {
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const pdf = await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
    const { canceled, filePath } = await dialog.showSaveDialog(win, { title: 'Salvar PDF', defaultPath: path.join(app.getPath('documents'), nome || 'documento.pdf'), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, pdf);
    shell.openPath(filePath);
    return filePath;
  } finally { w.destroy(); }
});
ipcMain.handle('backup', (e, json) => {
  const dir = PASTA_BACKUP();
  fs.mkdirSync(dir, { recursive: true });
  const agora = new Date();
  const nome = 'backup-' + agora.toISOString().slice(0, 10) + '.json';
  fs.writeFileSync(path.join(dir, nome), json);
  // apaga os mais antigos: fica só com os 2 mais recentes
  const arquivos = fs.readdirSync(dir).filter(f => /^backup-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse();
  arquivos.slice(MANTER).forEach(f => { try { fs.unlinkSync(path.join(dir, f)); } catch (err) { } });
  return { pasta: dir, arquivo: nome, total: Math.min(arquivos.length, MANTER) };
});
ipcMain.handle('abrirPastaBackup', () => { const dir = PASTA_BACKUP(); fs.mkdirSync(dir, { recursive: true }); return shell.openPath(dir); });

app.whenReady().then(() => {
  // entrega os arquivos do app direto do disco, com o tipo certo (não depende do Windows)
  const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
  protocol.handle('app', (req) => {
    try {
      let p = decodeURIComponent(new URL(req.url).pathname);
      if (!p || p === '/') p = '/index.html';
      const arquivo = path.normalize(path.join(WWW, p));
      if (!arquivo.startsWith(WWW)) return new Response('Proibido', { status: 403 });
      const dados = fs.readFileSync(arquivo);
      return new Response(dados, { status: 200, headers: { 'content-type': TIPOS[path.extname(arquivo).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-cache' } });
    } catch (e) {
      try { fs.appendFileSync(path.join(app.getPath('userData'), 'erros.txt'), new Date().toISOString() + ' ' + req.url + ' ' + e.message + '\n'); } catch (x) { }
      return new Response('Arquivo não encontrado', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
  });
  abrirJanela();
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
