// Mode éco, côté process principal : garde les dernières secondes de son en mémoire et,
// quand la détection locale entend le prénom, envoie seulement cet extrait à la transcription cloud.

const RATE = 24000;
const BYTES_PER_MS = (RATE * 2) / 1000;
/** son gardé en mémoire */
const KEEP_MS = 12_000;
/** son pris AVANT le prénom (le début de la phrase) */
const PRE_ROLL_MS = 3_000;
/** si la phrase ne finit pas, on coupe au bout de… */
const MAX_AFTER_HIT_MS = 6_000;
/** on attend au moins ça après le prénom (« Nicolas, tu peux… ») */
const MIN_AFTER_HIT_MS = 900;
/** silence qui marque la fin de la phrase */
const END_SILENCE_MS = 600;

export interface EcoOptions {
  apiKey: string;
  model: string;
  log: (s: string) => void;
  /** texte transcrit de l'extrait, avec l'heure de fin de phrase */
  onText: (text: string, speechEndAt: number) => void;
}

export class EcoChecker {
  private chunks: { at: number; pcm: Buffer }[] = [];
  private pending?: { hitAt: number; word: string; timer: NodeJS.Timeout; peak: number; quietSince: number };

  constructor(private o: EcoOptions) {}

  append(pcm: Buffer) {
    const now = Date.now();
    this.chunks.push({ at: now, pcm });
    while (this.chunks.length && now - this.chunks[0].at > KEEP_MS) this.chunks.shift();

    // fin de phrase = le niveau retombe nettement sous celui de la voix pendant END_SILENCE_MS
    const p = this.pending;
    if (!p) return;
    const level = rms(pcm);
    p.peak = Math.max(p.peak, level);
    const quiet = level < Math.max(0.006, p.peak * 0.12);
    if (!quiet) p.quietSince = 0;
    else if (!p.quietSince) p.quietSince = now;
    if (p.quietSince && now - p.quietSince >= END_SILENCE_MS && now - p.hitAt >= MIN_AFTER_HIT_MS) this.flush('fin de phrase');
  }

  /** la détection locale a entendu un prénom */
  hit(word: string) {
    if (this.pending) return;
    const hitAt = Date.now();
    this.o.log(`Éco : « ${word} » repéré en local, j'attends la fin de la phrase`);
    this.pending = { hitAt, word, peak: 0, quietSince: 0, timer: setTimeout(() => this.flush('durée max'), MAX_AFTER_HIT_MS) };
  }

  private flush(why: string) {
    const p = this.pending;
    if (!p) return;
    clearTimeout(p.timer);
    this.pending = undefined;
    // heure de fin de la parole (avant le silence d'attente), pour l'anti-écho et la latence
    const endAt = p.quietSince || Date.now();
    const from = p.hitAt - PRE_ROLL_MS;
    const pcm = Buffer.concat(this.chunks.filter((c) => c.at >= from).map((c) => c.pcm));
    this.o.log(`Éco : envoi de ${(pcm.length / BYTES_PER_MS / 1000).toFixed(1)} s au cloud (${why})`);
    this.transcribe(pcm)
      .then((text) => {
        this.o.log(`Éco : transcrit en ${Date.now() - endAt} ms`);
        if (text) this.o.onText(text, endAt);
      })
      .catch((err) => this.o.log(`Éco : transcription en erreur : ${(err as Error).message}`));
  }

  /**
   * La latence de l'API varie beaucoup (1 à 20 s) : on envoie l'extrait à deux modèles
   * en parallèle et on garde la première réponse ; l'autre requête est annulée.
   */
  private async transcribe(pcm: Buffer): Promise<string> {
    const body = new Blob([new Uint8Array(ulawWav(pcm))], { type: "audio/wav" });
    const models = [...new Set([this.o.model, 'whisper-1'])];
    const ctrls = models.map(() => new AbortController());
    const start = Date.now();
    try {
      return await Promise.any(models.map(async (model, i) => {
        const text = await this.request(body, model, ctrls[i].signal);
        this.o.log(`Éco : ${model} a répondu le premier (${Date.now() - start} ms)`);
        return text;
      }));
    } catch (err) {
      throw (err as AggregateError).errors?.[0] ?? err;
    } finally {
      ctrls.forEach((c) => c.abort());
    }
  }

  private async request(body: Blob, model: string, signal: AbortSignal): Promise<string> {
    const form = new FormData();
    form.append("file", body, "extrait.wav");
    form.append('model', model);
    form.append('language', 'fr');
    form.append('response_format', 'json');
    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.o.apiKey}` },
      body: form,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if (!res.ok) throw new Error(`${model} : HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    const j = (await res.json()) as { text?: string };
    return String(j.text ?? '').trim();
  }
}

/** niveau moyen (0 à 1) d'un morceau PCM16 */
function rms(pcm: Buffer): number {
  let sum = 0;
  const n = Math.floor(pcm.length / 2);
  for (let i = 0; i < n; i++) { const v = pcm.readInt16LE(i * 2) / 32768; sum += v * v; }
  return n ? Math.sqrt(sum / n) : 0;
}

/** PCM16 mono 24 kHz → fichier WAV */
export function wav(pcm: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/**
 * PCM16 mono 24 kHz → WAV μ-law 16 kHz : 3 fois plus léger que le WAV brut.
 * L'envoi est souvent limité par le débit montant : 225 Ko mettaient ~7 s, 75 Ko ~3 s.
 */
export function ulawWav(pcm: Buffer): Buffer {
  const OUT = 16000;
  const nIn = Math.floor(pcm.length / 2);
  const n = Math.floor((nIn * OUT) / RATE);
  const data = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    const x = (i * RATE) / OUT, j = Math.floor(x), f = x - j;
    const a = pcm.readInt16LE(j * 2), b = j + 1 < nIn ? pcm.readInt16LE((j + 1) * 2) : a;
    data[i] = ulaw(Math.round(a + (b - a) * f));
  }
  const h = Buffer.alloc(58);
  h.write('RIFF', 0); h.writeUInt32LE(50 + n, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(18, 16); h.writeUInt16LE(7, 20); h.writeUInt16LE(1, 22); // 7 = μ-law
  h.writeUInt32LE(OUT, 24); h.writeUInt32LE(OUT, 28); h.writeUInt16LE(1, 32); h.writeUInt16LE(8, 34); h.writeUInt16LE(0, 36);
  h.write('fact', 38); h.writeUInt32LE(4, 42); h.writeUInt32LE(n, 46);
  h.write('data', 50); h.writeUInt32LE(n, 54);
  return Buffer.concat([h, data]);
}

/** échantillon PCM16 → octet μ-law (G.711) */
function ulaw(s: number): number {
  const BIAS = 0x84, CLIP = 32635;
  const sign = s < 0 ? 0x80 : 0;
  let v = Math.min(Math.abs(s), CLIP) + BIAS;
  let exp = 7;
  for (let mask = 0x4000; (v & mask) === 0 && exp > 0; mask >>= 1) exp--;
  const mant = (v >> (exp + 3)) & 0x0f;
  return ~(sign | (exp << 4) | mant) & 0xff;
}
