import { contextBridge, ipcRenderer, webUtils } from "electron";

contextBridge.exposeInMainWorld("ytl", {
  getSettings: () => ipcRenderer.invoke("settings:get"),
  selectVideo: () => ipcRenderer.invoke("dialog:select-video"),
  selectThumbnail: () => ipcRenderer.invoke("dialog:select-thumbnail"),
  selectClientSecrets: () => ipcRenderer.invoke("dialog:select-client-secrets"),
  authorize: () => ipcRenderer.invoke("auth:start"),
  stopStream: () => ipcRenderer.invoke("stream:stop"),
  listSchedules: () => ipcRenderer.invoke("schedule:list"),
  createSchedule: (payload: unknown) => ipcRenderer.invoke("schedule:create", payload),
  cancelSchedule: (id: string) => ipcRenderer.invoke("schedule:cancel", id),
  openExternal: (url: string) => ipcRenderer.invoke("external:open", url),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  onLog: (callback: (message: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, message: string) => callback(message);
    ipcRenderer.on("stream:log", listener);
    return () => ipcRenderer.removeListener("stream:log", listener);
  },
  onState: (callback: (state: Record<string, unknown>) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: Record<string, unknown>) => callback(state);
    ipcRenderer.on("stream:state", listener);
    return () => ipcRenderer.removeListener("stream:state", listener);
  },
  onSchedulesChanged: (callback: (schedules: unknown[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, schedules: unknown[]) => callback(schedules);
    ipcRenderer.on("schedule:changed", listener);
    return () => ipcRenderer.removeListener("schedule:changed", listener);
  }
});
