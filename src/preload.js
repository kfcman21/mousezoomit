'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // main -> renderer
  onActivate: (cb) => ipcRenderer.on('activate', (e, data) => cb(data)),
  onDeactivate: (cb) => ipcRenderer.on('deactivate', (e, data) => cb(data)),
  onCursor: (cb) => ipcRenderer.on('cursor', (e, p) => cb(p)),

  // renderer -> main
  activate: (mode) => ipcRenderer.send('activate-mode', mode),
  closeOverlay: () => ipcRenderer.send('close-overlay'),
  saveImage: (dataURL) => ipcRenderer.send('save-image', dataURL),
  saveVideo: (arrayBuffer, ext) => ipcRenderer.send('save-video', arrayBuffer, ext),
});
