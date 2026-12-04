// Avisa o app que ele está rodando no programa do Windows
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('WMIX_DESKTOP', { plataforma: process.platform });
