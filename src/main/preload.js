const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
contextBridge.exposeInMainWorld('puxa', {
  platform: process.platform,
  state: call('state'),
  addText: call('add-text'),
  addFiles: (files) => ipcRenderer.invoke('add-files', files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
  pickFiles: call('pick-files'),
  pickFolder: call('pick-folder'),
  setLang: call('set-lang'),
  start: call('start'),
  cancel: call('cancel'),
  remove: call('remove'),
  reveal: call('reveal'),
  on: (channel, fn) => {
    if (['job', 'removed', 'tool'].includes(channel)) ipcRenderer.on(channel, (_e, data) => fn(data));
  },
});
