// Moteur audio côté interface :
//  - écoute le son de la visio (son système) et l'envoie à la transcription ;
//  - fabrique le flux du micro virtuel : vrai micro (si non coupé) + réponses MP3.
import type { PresenceApi } from '../src/shared';

declare global { interface Window { presence: PresenceApi } }
type SinkCtx = AudioContext & { setSinkId(id: string): Promise<void> };

const CHUNK = 2400; // 100 ms à 24 kHz

export class AudioEngine {
  private capCtx?: AudioContext;
  private capStream?: MediaStream;
  private outCtx?: SinkCtx;
  private monitorCtx?: AudioContext;
  private micStream?: MediaStream;
  private micGain?: GainNode;
  private micMuted = true;
  private playing = 0;
  private cache = new Map<string, AudioBuffer>();
  private raw = new Map<string, ArrayBuffer>();
  monitor = true;
  /** niveau (0-1) du son de la visio, pour le vumètre */
  level = 0;

  async startCapture() {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      video: { width: 2, height: 2, frameRate: 1 },
    });
    // Sur macOS, arrêter la piste vidéo arrête aussi le son : on la garde, désactivée.
    stream.getVideoTracks().forEach((t) => { t.enabled = false; });
    const tracks = stream.getAudioTracks();
    window.presence.log(`Capture : ${tracks.length} piste(s) audio ${tracks.map((t) => `${t.label} [${t.readyState}${t.muted ? ', muette' : ''}] ${JSON.stringify(t.getSettings())}`).join(' | ')}`);
    tracks.forEach((t) => { t.onended = () => window.presence.log('Capture : piste audio terminée'); t.onmute = () => window.presence.log('Capture : piste audio muette'); });
    if (!tracks.length) throw new Error("Pas de piste audio système (autorise l'enregistrement d'écran et audio)");
    setInterval(() => window.presence.log(`Capture : niveau ${this.level.toFixed(3)}, contexte ${this.capCtx?.state}`), 5000);
    this.capStream = stream;
    const ctx = new AudioContext({ sampleRate: 24000 });
    this.capCtx = ctx;
    await ctx.audioWorklet.addModule('pcm-worklet.js');
    const node = new AudioWorkletNode(ctx, 'pcm-tap');
    const sink = ctx.createGain();
    sink.gain.value = 0;
    ctx.createMediaStreamSource(stream).connect(node).connect(sink).connect(ctx.destination);

    let pending = new Int16Array(CHUNK);
    let n = 0;
    let peak = 0;
    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      for (const v of e.data) {
        const s = Math.max(-1, Math.min(1, v));
        peak = Math.max(peak, Math.abs(s));
        pending[n++] = s * 32767;
        if (n === CHUNK) {
          window.presence.sendPcm(pending.buffer);
          pending = new Int16Array(CHUNK);
          n = 0;
          this.level = this.level * 0.6 + peak * 0.4;
          peak = 0;
        }
      }
    };
  }

  /** (Re)construit la sortie vers le micro virtuel. */
  async startOutput(outputDeviceId: string, micDeviceId: string) {
    await this.outCtx?.close();
    this.micStream?.getTracks().forEach((t) => t.stop());
    const ctx = new AudioContext({ latencyHint: 'interactive' }) as SinkCtx;
    if (outputDeviceId) await ctx.setSinkId(outputDeviceId);
    this.outCtx = ctx;
    this.cache.clear();

    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: micDeviceId ? { exact: micDeviceId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.micGain = ctx.createGain();
    this.micGain.gain.value = this.micMuted ? 0 : 1;
    ctx.createMediaStreamSource(this.micStream).connect(this.micGain).connect(ctx.destination);
    this.monitorCtx ??= new AudioContext();
  }

  setMicMuted(m: boolean) {
    this.micMuted = m;
    this.applyMicGain();
  }

  private applyMicGain() {
    if (!this.micGain || !this.outCtx) return;
    // pendant une réponse, on coupe le vrai micro pour ne pas mélanger
    const target = this.micMuted || this.playing > 0 ? 0 : 1;
    this.micGain.gain.setTargetAtTime(target, this.outCtx.currentTime, 0.02);
  }

  private async buffer(ctx: BaseAudioContext, id: string): Promise<AudioBuffer> {
    if (!this.raw.has(id)) this.raw.set(id, await window.presence.readClip(id));
    // decodeAudioData consomme le buffer : on en passe une copie
    return ctx.decodeAudioData(this.raw.get(id)!.slice(0));
  }

  /** Joue un clip dans le micro virtuel (toVisio) et/ou dans le casque. Résout à la fin. */
  async play(id: string, opts: { toVisio: boolean; toMonitor: boolean }): Promise<void> {
    window.presence.playback(true);
    try { await this.playInner(id, opts); } finally { window.presence.playback(false); }
  }

  private async playInner(id: string, opts: { toVisio: boolean; toMonitor: boolean }): Promise<void> {
    const jobs: Promise<void>[] = [];
    if (opts.toVisio && this.outCtx) {
      const ctx = this.outCtx;
      let buf = this.cache.get(id);
      if (!buf) { buf = await this.buffer(ctx, id); this.cache.set(id, buf); }
      this.playing++;
      this.applyMicGain();
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      jobs.push(new Promise((res) => { src.onended = () => { this.playing--; this.applyMicGain(); res(); }; }));
      src.start(0, leadIn(buf));
    }
    if (opts.toMonitor && this.monitorCtx) {
      const ctx = this.monitorCtx;
      const buf = await this.buffer(ctx, id);
      const g = ctx.createGain();
      g.gain.value = 0.6;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(g).connect(ctx.destination);
      jobs.push(new Promise((res) => { src.onended = () => res(); }));
      src.start(0, leadIn(buf));
    }
    await Promise.all(jobs);
  }

  /** Décode les clips à l'avance : la première réponse part sans attendre le décodage. */
  async preload(ids: string[]) {
    const ctx = this.outCtx;
    if (!ctx) return;
    for (const id of ids) {
      if (this.cache.has(id)) continue;
      try { this.cache.set(id, await this.buffer(ctx, id)); } catch { /* clip illisible : on verra à la lecture */ }
    }
  }

  forget(id: string) { this.cache.delete(id); this.raw.delete(id); }
}

/**
 * Silence en début de clip, en secondes (à sauter) : beaucoup d'enregistrements commencent
 * par un blanc, qui s'ajoute au délai de réponse. On garde 30 ms avant le premier son.
 */
const leadCache = new WeakMap<AudioBuffer, number>();
export function leadIn(buf: AudioBuffer): number {
  const known = leadCache.get(buf);
  if (known !== undefined) return known;
  let first = buf.length;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < Math.min(first, d.length); i++) if (Math.abs(d[i]) > 0.02) { first = i; break; }
  }
  const sec = first >= buf.length ? 0 : Math.max(0, first / buf.sampleRate - 0.03);
  leadCache.set(buf, sec);
  return sec;
}

export async function listDevices() {
  const all = await navigator.mediaDevices.enumerateDevices();
  return {
    inputs: all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications'),
    outputs: all.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications'),
  };
}

/** Repère le micro virtuel installé (BlackHole sur Mac, VB-Cable sur Windows). */
export function isVirtualCable(label: string) {
  return /blackhole|cable input|vb-audio|loopback/i.test(label);
}
