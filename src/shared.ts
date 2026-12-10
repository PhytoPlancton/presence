// Types partagés entre le process principal et l'interface.

/** presence : répond à un appel (« Présent ») ; question : répond à une vraie question (« Je capte mal… ») */
export type ClipKind = 'presence' | 'question';

export interface Clip {
  id: string;
  name: string;
  file: string;
  /** absent sur les anciens réglages = presence */
  kind?: ClipKind;
}

export type VerdictAction = 'played' | 'disarmed' | 'cooldown' | 'noclip' | 'ignored';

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
  /** mode éco : le prénom est repéré en local (Vosk) ; le cloud ne transcrit que quelques secondes autour */
  eco: boolean;
  /** vidéo de la fausse caméra (copiée dans le dossier de l'app) */
  video?: { name: string; file: string };
  /** la caméra se fige de temps en temps ~3 min, comme une connexion qui lâche */
  cameraDrops: boolean;
  /** messages sur le téléphone (EDJ-Labs) : numéro +33… ou email iCloud */
  notifyTo: string;
  /** jeton EDJ-Labs (sinon EDJ_API_TOKEN dans le .env) */
  notifyToken: string;
  /** message quand on t'appelle, te pose une question, ou quand le prof fait l'appel */
  notifyCalls: boolean;
  /** enregistre le cours tant que c'est armé, synthèse quand on désarme */
  recordCourse: boolean;
}

export const defaultSettings: Settings = {
  names: [],
  clips: [],
  armed: false,
  micMuted: true,
  micDeviceId: '',
  outputDeviceId: '',
  monitor: true,
  delayMinMs: 0,
  delayMaxMs: 250,
  cooldownSec: 15,
  eco: true,
  cameraDrops: true,
  notifyTo: '',
  notifyToken: '',
  notifyCalls: true,
  recordCourse: true,
};

export type AppEvent =
  | { kind: 'status'; status: 'connecting' | 'listening' | 'speech' | 'error' | 'nokey'; detail?: string }
  | { kind: 'partial'; text: string }
  | { kind: 'level'; level: number }
  | { kind: 'capture'; native: boolean }
  | { kind: 'heard'; id: number; text: string; at: number; matched: string | null }
  | { kind: 'verdict'; id: number; intent: 'call' | 'question' | 'none'; reason: string; ms: number; action: VerdictAction }
  | { kind: 'trigger'; id: number; clipId: string; delayMs: number; latencyMs: number }
  | { kind: 'course'; state: string };

export interface PresenceApi {
  getSettings(): Promise<Settings>;
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  addClips(files: File[], kind: ClipKind): Promise<Settings>;
  removeClip(id: string): Promise<Settings>;
  readClip(id: string): Promise<ArrayBuffer>;
  sendPcm(pcm: ArrayBuffer): void;
  /** signale le début / la fin de lecture d'un clip (pour ne pas s'entendre soi-même) */
  playback(playing: boolean): void;
  onEvent(cb: (e: AppEvent) => void): void;
  log(s: string): void;
  /** mode éco : son de la visio (PCM16 mono 24 kHz) envoyé à la détection locale */
  onPcm(cb: (pcm: ArrayBuffer) => void): void;
  /** mode éco : la détection locale a entendu un prénom */
  kwsHit(word: string): void;
  /** fausse caméra */
  setVideo(file: File): Promise<Settings>;
  removeVideo(): Promise<Settings>;
  readVideo(): Promise<ArrayBuffer | null>;
  openCamera(): void;
  /** commande envoyée à la fenêtre caméra (« figer maintenant », « reprendre ») */
  cameraCmd(cmd: CameraCmd): void;
  onCameraCmd(cb: (cmd: CameraCmd) => void): void;
  /** la fenêtre caméra indique son état (affiché dans son titre) */
  cameraState(state: string): void;
  onCameraState(cb: (state: string) => void): void;
  /** envoie un message de test au téléphone ; renvoie « ok » ou l'erreur */
  notifyTest(): Promise<string>;
  /** fait la synthèse du cours enregistré maintenant */
  summarizeNow(): void;
}

export type CameraCmd = 'freeze' | 'resume' | 'reload' | 'glitch';
