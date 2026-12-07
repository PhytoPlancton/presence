import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { AppEvent, ClipKind, PresenceApi, Settings } from './shared';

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
};

contextBridge.exposeInMainWorld('presence', api);
