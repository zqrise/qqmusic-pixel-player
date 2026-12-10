const { contextBridge, ipcRenderer } = require('electron');

const actions = new Set([
  'settings', 'window', 'status', 'qr', 'poll', 'logout',
  'search', 'playlists', 'tracks', 'recommend', 'lyric', 'stream', 'cover'
]);

contextBridge.exposeInMainWorld('player', {
  async call(action, arg = {}) {
    if (!actions.has(action)) throw new Error('未知操作');
    const reply = await ipcRenderer.invoke('player:call', action, arg);
    if (!reply.ok) {
      const error = new Error(reply.message);
      error.code = reply.code;
      throw error;
    }
    return reply.data;
  },
  onCommand(callback) {
    const listener = (_event, command) => callback(command);
    ipcRenderer.on('player:command', listener);
    return () => ipcRenderer.removeListener('player:command', listener);
  }
});