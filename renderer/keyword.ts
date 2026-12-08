// Mode éco : repère le prénom en local avec Vosk (WebAssembly), sans rien envoyer sur internet.
// Volontairement « trop sensible » (il entend aussi Nicole, nicotine…) : le tri fin est fait ensuite
// par le cloud, sur les quelques secondes autour du prénom seulement.
import { createModel, type Model, type KaldiRecognizer } from 'vosk-browser';
// ~400 mots français courants : la parole ordinaire est rattachée à eux plutôt qu'au prénom.
// Sans eux, Vosk « entend » le prénom dans une phrase sur quatre (mesuré : 12/30 faux → 1/30).
import filler from './filler-fr.json';

const MODEL_URL = 'presence://model/vosk-fr.tar.gz';
const RATE = 24000;

/** minuscules sans accents, comme dans le lexique du modèle */
const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z' ]+/g, ' ').trim();

export class KeywordSpotter {
  private model?: Model;
  private rec?: KaldiRecognizer;
  private words: string[] = [];
  /** un seul déclenchement par phrase */
  private firedThisUtterance = false;
  onHit: (word: string) => void = () => {};
  onLog: (s: string) => void = () => {};

  async load() {
    if (this.model) return;
    const t0 = performance.now();
    this.model = await createModel(MODEL_URL, -1);
    this.onLog(`Détection locale prête (${Math.round(performance.now() - t0)} ms)`);
  }

  /** (re)crée le recognizer avec la liste de prénoms (chaque mot de chaque variante) */
  setNames(names: string[]) {
    if (!this.model) return;
    this.words = [...new Set(names.flatMap((n) => plain(n).split(' ')).filter((w) => w.length >= 3))];
    this.rec?.remove();
    this.rec = undefined;
    if (!this.words.length) return;
    // grammaire = prénoms + mots courants + [unk] pour le reste
    const others = (filler as string[]).filter((w) => !this.words.includes(w));
    const rec = new this.model.KaldiRecognizer(RATE, JSON.stringify([...this.words, ...others, '[unk]']));
    rec.on('partialresult', (m: any) => this.check(String(m.result?.partial ?? '')));
    rec.on('result', (m: any) => {
      this.check(String(m.result?.text ?? ''));
      this.firedThisUtterance = false;
    });
    this.rec = rec;
    this.onLog(`Détection locale : ${this.words.join(', ')}`);
  }

  feed(pcm: ArrayBuffer) {
    if (!this.rec) return;
    const i16 = new Int16Array(pcm);
    const f32 = new Float32Array(i16.length);
    for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
    this.rec.acceptWaveformFloat(f32, RATE);
  }

  private check(text: string) {
    if (this.firedThisUtterance || !text) return;
    const hit = text.split(' ').find((w) => this.words.includes(w));
    if (!hit) return;
    this.firedThisUtterance = true;
    this.onHit(hit);
  }
}
