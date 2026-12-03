// Types partagés entre le process principal et l'interface.

export interface Clip {
  id: string;
  name: string;
  file: string;
}

export interface Settings {
  names: string[];
  clips: Clip[];
  armed: boolean;
  micMuted: boolean;
  micDeviceId: string;
  outputDeviceId: string;
  /** entendre la réponse jouée dans son propre casque */
  monitor: boolean;
  /** délai ajouté (aléatoire entre min et max) avant de jouer la réponse */
  delayMinMs: number;
  delayMaxMs: number;
  cooldownSec: number;
}

export const defaultSettings: Settings = {
  names: [],
  clips: [],
  armed: false,
  micMuted: true,
  micDeviceId: '',
  outputDeviceId: '',
  monitor: true,
  delayMinMs: 200,
  delayMaxMs: 700,
  cooldownSec: 15,
};

export type AppEvent =
  | { kind: 'status'; status: 'connecting' | 'listening' | 'speech' | 'error' | 'nokey'; detail?: string }
  | { kind: 'partial'; text: string }
  | { kind: 'level'; level: number }
  | { kind: 'capture'; native: boolean }
  | { kind: 'heard'; id: number; text: string; at: number; matched: string | null }
  | { kind: 'verdict'; id: number; call: boolean; reason: string; ms: number; action: 'played' | 'disarmed' | 'cooldown' | 'noclip' | 'ignored' }
  | { kind: 'trigger'; id: number; clipId: string; delayMs: number; latencyMs: number };

export interface PresenceApi {
  getSettings(): Promise<Settings>;
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  addClips(files: File[]): Promise<Settings>;
  removeClip(id: string): Promise<Settings>;
  readClip(id: string): Promise<ArrayBuffer>;
  sendPcm(pcm: ArrayBuffer): void;
  /** signale le début / la fin de lecture d'un clip (pour ne pas s'entendre soi-même) */
  playback(playing: boolean): void;
  onEvent(cb: (e: AppEvent) => void): void;
  log(s: string): void;
}
