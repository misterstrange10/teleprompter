const { contextBridge, ipcRenderer: ipc } = require('electron');
contextBridge.exposeInMainWorld('prompter', {
  mac: process.platform === 'darwin',
  close: () => ipc.send('close'),
  hide: () => ipc.send('hide'),
  snap: () => ipc.send('snap'),
  float: on => ipc.send('float', !!on),
  playing: on => ipc.send('playing', !!on),
  setHeight: h => ipc.send('size', null, h),
  setSize: (w, h) => ipc.send('size', w, h),
  micAllowed: () => ipc.invoke('mic'),
  micSettings: () => ipc.send('mic-settings'),
  on: fn => ipc.on('do', (_, what) => fn(what))
});
