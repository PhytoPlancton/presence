import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { AppEvent, CameraCmd, ClipKind, PresenceApi, Settings } from './shared';

const api: PresenceApi = {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch: Partial<Settings>) => ipcRenderer.invoke('settings:set', patch),
  addClips: (files: File[], kind: ClipKind) => ipcRenderer.invoke('clips:add', files.map((f) => webUtils.getPathForFile(f)), kind),
  removeClip: (id: string) => ipcRenderer.invoke('clips:remove', id),
  readClip: (id: string) => ipcRenderer.invoke('clips:read', id),
  sendPcm: (pcm: ArrayBuffer) => ipcRenderer.send('audio:pcm', pcm),
  playback: (playing: boolean) => ipcRenderer.send('playback', playing),
  onEvent: (cb: (e: AppEvent) => void) => { ipcRenderer.on('event', (_e, ev: AppEvent) => cb(ev)); },
  log: (s: string) => ipcRenderer.send('log', s),
  onPcm: (cb: (pcm: ArrayBuffer) => void) => { ipcRenderer.on('pcm', (_e, pcm: Uint8Array) => cb(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer)); },
  kwsHit: (word: string) => ipcRenderer.send('kws:hit', word),
  setVideo: (file: File) => ipcRenderer.invoke('video:set', webUtils.getPathForFile(file)),
  removeVideo: () => ipcRenderer.invoke('video:remove'),
  readVideo: () => ipcRenderer.invoke('video:read'),
  openCamera: () => ipcRenderer.send('camera:open'),
  cameraCmd: (cmd: CameraCmd) => ipcRenderer.send('camera:cmd', cmd),
  onCameraCmd: (cb: (cmd: CameraCmd) => void) => { ipcRenderer.on('camera:cmd', (_e, cmd: CameraCmd) => cb(cmd)); },
  cameraState: (state: string) => ipcRenderer.send('camera:state', state),
  onCameraState: (cb: (state: string) => void) => { ipcRenderer.on('camera:state', (_e, s: string) => cb(s)); },
  notifyTest: () => ipcRenderer.invoke('notify:test'),
  summarizeNow: () => ipcRenderer.send('course:summarize'),
};

contextBridge.exposeInMainWorld('presence', api);
