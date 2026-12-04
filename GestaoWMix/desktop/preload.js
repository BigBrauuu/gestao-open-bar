// Funções do Windows que o app pode usar (PDF, backup, zoom, tela cheia)
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('WMIX_DESKTOP', {
  plataforma: process.platform,
  salvarPDF: (html, nome) => ipcRenderer.invoke('pdf', html, nome),
  backup: json => ipcRenderer.invoke('backup', json),
  abrirPastaBackup: () => ipcRenderer.invoke('abrirPastaBackup'),
  zoom: passo => ipcRenderer.invoke('zoom', passo),
  telaCheia: () => ipcRenderer.invoke('telaCheia'),
  aoZoom: cb => ipcRenderer.on('zoom', (e, v) => cb(v))
});
