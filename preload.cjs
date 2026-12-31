const { contextBridge, ipcRenderer } = require('electron');
const call = channel => async (name, ...args) => {
  const r = await ipcRenderer.invoke(channel, name, ...args);
  if (r.error) throw new Error(r.error);
  return r.value;
};
contextBridge.exposeInMainWorld('ww', {
  world: call('world'),
  app: call('app'),
  on: fn => { ipcRenderer.on('event', (e, name, data) => fn(name, data)); },
  flushed: ok => ipcRenderer.send('flushed', ok),
});
