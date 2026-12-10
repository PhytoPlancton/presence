// Enregistre le son du cours pendant que Présence est armé, puis en fait une synthèse :
// transcription par morceaux de 8 min (OpenAI), puis résumé structuré par un LLM.
// Le son est gardé en μ-law 16 kHz (~1 Mo/min), les longs silences ne sont pas écrits.

import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { rms, ulaw16k, ulawWavFromBytes } from './ecoCheck';

const BYTES_PER_SEC = 16000;
/** au-delà de ce silence continu, on n'écrit plus (pas de son inutile à transcrire) */
const MAX_SILENCE_MS = 3000;
/** morceau envoyé à la transcription */
const CHUNK_SEC = 8 * 60;

export class CourseRecorder {
  private fd?: number;
  private file?: string;
  private startedAt = 0;
  private written = 0;
  private silentMs = 0;

  constructor(private dir: string, private log: (s: string) => void) {
    mkdirSync(dir, { recursive: true });
  }

  get recording() { return this.fd !== undefined; }
  get seconds() { return this.written / BYTES_PER_SEC; }

  append(pcm: Buffer) {
    if (this.fd === undefined) {
      this.startedAt = Date.now();
      this.file = join(this.dir, `${stamp(new Date())}.ulaw`);
      this.fd = openSync(this.file, 'a');
      this.written = 0;
      this.log(`Cours : enregistrement démarré (${this.file})`);
    }
    const ms = pcm.length / 48; // PCM16 24 kHz
    if (rms(pcm) < 0.004) this.silentMs += ms; else this.silentMs = 0;
    if (this.silentMs > MAX_SILENCE_MS) return;
    const b = ulaw16k(pcm);
    writeSync(this.fd, b);
    this.written += b.length;
  }

  /** arrête l'enregistrement ; renvoie le fichier et sa durée utile */
  stop(): { file: string; seconds: number; startedAt: number } | undefined {
    if (this.fd === undefined || !this.file) return undefined;
    closeSync(this.fd);
    this.fd = undefined;
    const out = { file: this.file, seconds: this.seconds, startedAt: this.startedAt };
    this.log(`Cours : enregistrement arrêté (${Math.round(out.seconds / 60)} min de parole)`);
    return out;
  }

  /** le dernier enregistrement pas encore résumé (s'il y en a un) */
  latest(): string | undefined {
    const files = readdirSync(this.dir).filter((f) => f.endsWith('.ulaw')).sort();
    return files.length ? join(this.dir, files[files.length - 1]) : undefined;
  }
}

function stamp(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}h${p(d.getMinutes())}`;
}

export interface SummaryOptions {
  apiKey: string;
  sttModel: string;
  llmModel: string;
  /** dossier où écrire la synthèse (.md) */
  outDir: string;
  /** mots à bien orthographier (ton prénom…) */
  names: string[];
  log: (s: string) => void;
  progress: (s: string) => void;
}

/** transcrit tout l'enregistrement puis écrit la synthèse ; renvoie le chemin du .md et le résumé */
export async function summarizeCourse(file: string, o: SummaryOptions): Promise<{ path: string; summary: string }> {
  const audio = readFileSync(file);
  const size = CHUNK_SEC * BYTES_PER_SEC;
  const parts: Buffer[] = [];
  for (let i = 0; i < audio.length; i += size) parts.push(audio.subarray(i, i + size));
  if (!parts.length || audio.length < 30 * BYTES_PER_SEC) throw new Error('enregistrement trop court');

  // transcription : 3 morceaux à la fois, dans l'ordre
  const texts: string[] = new Array(parts.length).fill('');
  let done = 0;
  const work = parts.map((p, i) => async () => {
    texts[i] = await transcribePart(p, o, i);
    o.progress(`Transcription ${++done}/${parts.length}…`);
  });
  o.progress(`Transcription 0/${parts.length}…`);
  await pool(work, 3);
  const transcript = texts.filter(Boolean).join('\n\n');
  o.log(`Cours : transcrit (${transcript.length} caractères)`);

  o.progress('Synthèse…');
  const summary = await summarize(transcript, o);
  mkdirSync(o.outDir, { recursive: true });
  const name = file.split(/[\\/]/).pop()!.replace(/\.ulaw$/, '');
  const path = join(o.outDir, `Cours ${name}.md`);
  const md = `# Cours du ${name}\n\n${summary}\n\n---\n\n## Transcription complète\n\n${transcript}\n`;
  writeFileSync(path, md);
  o.log(`Cours : synthèse écrite (${path})`);
  return { path, summary };
}

async function transcribePart(data: Buffer, o: SummaryOptions, i: number): Promise<string> {
  const models = [o.sttModel, o.sttModel, 'whisper-1'];
  let last: unknown;
  for (const model of models) {
    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(ulawWavFromBytes(data))], { type: 'audio/wav' }), `partie-${i + 1}.wav`);
      form.append('model', model);
      form.append('language', 'fr');
      form.append('response_format', 'json');
      if (o.names.length) form.append('prompt', `Cours en français. Noms : ${o.names.join(', ')}.`);
      const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${o.apiKey}` },
        body: form,
        signal: AbortSignal.timeout(180_000),
      });
      if (!res.ok) throw new Error(`${model} HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      return String(((await res.json()) as { text?: string }).text ?? '').trim();
    } catch (err) {
      last = err;
      o.log(`Cours : partie ${i + 1} en erreur (${(err as Error).message}), nouvel essai`);
    }
  }
  throw last;
}

async function summarize(transcript: string, o: SummaryOptions): Promise<string> {
  const me = o.names[0] ?? 'l\'étudiant';
  const system = `Tu fais la synthèse complète d'un cours pour ${me}, qui n'a pas pu suivre.
La transcription est automatique (fautes possibles, plusieurs voix mélangées). Écris en français, en Markdown :
## L'essentiel (5 lignes max)
## Plan du cours
## Contenu détaillé — par partie, avec les notions, définitions, formules, exemples et chiffres donnés
## À retenir pour l'examen — ce que le prof a souligné, répété, ou annoncé comme important
## Travail à faire et dates — devoirs, lectures, rendus, examens, avec les échéances
## ${me} et l'appel — si on a appelé ${me} (son nom ou prénom, même mal transcrit), à quel moment, et s'il a répondu
## Questions posées à ${me} ou à la classe — et les réponses données
## Points flous — ce qui n'est pas clair dans la transcription
Sois fidèle : n'invente rien qui ne soit pas dans la transcription. Si une partie est vide, écris « rien de noté ».`;
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${o.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: o.llmModel,
      temperature: 0.2,
      messages: [{ role: 'system', content: system }, { role: 'user', content: `Transcription du cours :\n\n${transcript}` }],
    }),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) throw new Error(`synthèse HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  const j: any = await res.json();
  return String(j.choices?.[0]?.message?.content ?? '').trim();
}

async function pool(tasks: (() => Promise<void>)[], n: number) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, async () => {
    while (next < tasks.length) await tasks[next++]();
  }));
}

export function removeRecording(file: string) {
  try { if (existsSync(file) && statSync(file).isFile()) unlinkSync(file); } catch { /* pas grave */ }
}
