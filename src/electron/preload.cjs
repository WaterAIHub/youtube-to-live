const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("ytl", {
  getSettings: () => ipcRenderer.invoke("settings:get"),
  selectVideo: () => ipcRenderer.invoke("dialog:select-video"),
  selectThumbnail: () => ipcRenderer.invoke("dialog:select-thumbnail"),
  selectClientSecrets: () => ipcRenderer.invoke("dialog:select-client-secrets"),
  authorize: () => ipcRenderer.invoke("auth:start"),
  stopStream: () => ipcRenderer.invoke("stream:stop"),
  listSchedules: () => ipcRenderer.invoke("schedule:list"),
  createSchedule: (payload) => ipcRenderer.invoke("schedule:create", payload),
  cancelSchedule: (id) => ipcRenderer.invoke("schedule:cancel", id),
  openExternal: (url) => ipcRenderer.invoke("external:open", url),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  onLog: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on("stream:log", listener);
    return () => ipcRenderer.removeListener("stream:log", listener);
  },
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("stream:state", listener);
    return () => ipcRenderer.removeListener("stream:state", listener);
  },
  onSchedulesChanged: (callback) => {
    const listener = (_event, schedules) => callback(schedules);
    ipcRenderer.on("schedule:changed", listener);
    return () => ipcRenderer.removeListener("schedule:changed", listener);
  }
});
