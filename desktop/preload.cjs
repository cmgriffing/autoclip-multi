const {contextBridge, webUtils} = require('electron');

contextBridge.exposeInMainWorld('autoclipFiles', {
  pathForFile: file => webUtils.getPathForFile(file),
});
