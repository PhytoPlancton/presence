// Transcription temps réel du son de la visio (OpenAI Realtime, mode transcription).
import WebSocket from 'ws';

export interface TranscriberOptions {
  apiKey: string;
  model: string;
  silenceMs: number;
  log: (s: string) => void;
}

export class Transcriber {
  private ws?: WebSocket;
  private ready = false;
  private partial = '';
  private closedOnPurpose = false;
  onPartial: (text: string) => void = () => {};
  onFinal: (text: string, at: number) => void = () => {};
  onStatus: (status: 'connecting' | 'listening' | 'speech' | 'error', detail?: string) => void = () => {};
  /** heure (ms) où la personne a fini de parler, pour mesurer la latence */
  private speechStoppedAt = 0;

  constructor(private o: TranscriberOptions) {}

  connect() {
    this.closedOnPurpose = false;
    this.onStatus('connecting');
    const ws = new WebSocket('wss://api.openai.com/v1/realtime?intent=transcription', {
      headers: { Authorization: `Bearer ${this.o.apiKey}` },
    });
    this.ws = ws;
    ws.on('open', () => {
      this.o.log('Realtime: connecté');
      this.configure();
      this.ready = true;
      this.onStatus('listening');
    });
    ws.on('message', (data) => this.handle(data.toString()));
    ws.on('error', (err) => this.o.log(`Realtime erreur: ${err.message}`));
    ws.on('close', () => {
      this.ready = false;
      if (this.closedOnPurpose || ws !== this.ws) return;
      this.o.log('Realtime fermé — reconnexion dans 2 s');
      this.onStatus('error', 'Reconnexion…');
      setTimeout(() => this.connect(), 2000);
    });
  }

  /**
   * (Re)envoie la config.
   * Volontairement SANS prompt ni langue imposée : avec un indice du type « Prénoms possibles : Nicolas »,
   * le modèle recrache l'indice sur du bruit ou de l'anglais (faux appels), et une langue imposée
   * fait « traduire » l'anglais en français en inventant des mots. Le prénom est retrouvé ensuite
   * par une recherche tolérante aux fautes (detector.ts).
   */
  configure() {
    this.send({
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24000 },
            noise_reduction: { type: 'far_field' },
            transcription: { model: this.o.model },
            turn_detection: { type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: this.o.silenceMs },
          },
        },
      },
    });
  }

  close() {
    this.closedOnPurpose = true;
    this.ws?.close();
  }

  /** PCM16 mono 24 kHz */
  append(pcm: Buffer) {
    if (!this.ready) return;
    this.send({ type: 'input_audio_buffer.append', audio: pcm.toString('base64') });
  }

  private send(obj: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  private handle(raw: string) {
    let j: any;
    try { j = JSON.parse(raw); } catch { return; }
    switch (j.type) {
      case 'conversation.item.input_audio_transcription.delta':
        this.partial += j.delta ?? '';
        this.onPartial(this.partial);
        break;
      case 'conversation.item.input_audio_transcription.completed': {
        const text = String(j.transcript ?? '').trim();
        this.partial = '';
        this.onPartial('');
        if (text) {
          const lag = this.speechStoppedAt ? Date.now() - this.speechStoppedAt : -1;
          this.o.log(`Entendu (${lag} ms après fin de parole): ${text}`);
          this.onFinal(text, this.speechStoppedAt || Date.now());
        }
        break;
      }
      case 'input_audio_buffer.speech_started':
        this.onStatus('speech');
        break;
      case 'input_audio_buffer.speech_stopped':
        this.speechStoppedAt = Date.now();
        this.onStatus('listening');
        break;
      case 'error':
        this.o.log(`Realtime ERROR: ${raw}`);
        this.onStatus('error', j.error?.message ?? 'Erreur de transcription');
        break;
      case 'session.created':
      case 'session.updated':
        this.o.log(`Realtime: ${j.type}`);
        break;
    }
  }
}
