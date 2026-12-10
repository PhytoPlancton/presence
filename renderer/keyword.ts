// Mode éco : repère le prénom en local avec Vosk (WebAssembly), sans rien envoyer sur internet.
// Volontairement « trop sensible » (il entend aussi Nicole, nicotine…) : le tri fin est fait ensuite
// par le cloud, sur les quelques secondes autour du prénom seulement.
import { createModel, type Model, type KaldiRecognizer } from 'vosk-browser';
// ~400 mots français courants : la parole ordinaire est rattachée à eux plutôt qu'au prénom.
// Sans eux, Vosk « entend » le prénom dans une phrase sur quatre (mesuré : 12/30 faux → 1/30).
import filler from './filler-fr.json';
import { phonIndex, soundAlikes } from '../src/detector';

const MODEL_URL = 'presence://model/vosk-fr.tar.gz';
const VOCAB_URL = 'presence://model/vosk-fr-words.txt';
/** l'appel de la classe, même sans ton nom (« Présent ! », « je fais l'appel ») */
const ROLL_CALL = ['present', 'presente', 'appel'];
const RATE = 24000;

/** minuscules sans accents, comme dans le lexique du modèle */
const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z' ]+/g, ' ').trim();

export class KeywordSpotter {
  private model?: Model;
  private rec?: KaldiRecognizer;
  private words: string[] = [];
  /** mots du modèle (pour savoir quels noms il ne connaît pas) et index par prononciation */
  private vocab?: Set<string>;
  private vocabIdx?: Map<string, string[]>;
  /** « mon io » → « monniot » : sons proches entendus à la place d'un nom inconnu du modèle */
  private alias = new Map<string, string>();
  /** un seul déclenchement par phrase */
  private firedThisUtterance = false;
  onHit: (word: string) => void = () => {};
  onLog: (s: string) => void = () => {};

  async load() {
    if (this.model) return;
    const t0 = performance.now();
    this.model = await createModel(MODEL_URL, -1);
    try {
      const res = await fetch(VOCAB_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = (await res.text()).split('\n').filter(Boolean);
      // garde-fou : sans vrai vocabulaire, on garde les noms tels quels plutôt que de les écarter
      if (list.length < 10_000) throw new Error(`${list.length} mots seulement`);
      this.vocab = new Set(list);
      this.vocabIdx = phonIndex(list);
    } catch (err) { this.onLog(`Détection locale : vocabulaire illisible (${(err as Error).message}), noms rares non couverts`); }
    this.onLog(`Détection locale prête (${Math.round(performance.now() - t0)} ms)`);
  }

  /** (re)crée le recognizer avec la liste de prénoms (chaque mot de chaque variante) */
  setNames(names: string[]) {
    if (!this.model) return;
    this.words = [...new Set(names.flatMap((n) => plain(n).split(' ')).filter((w) => w.length >= 3))];
    this.rec?.remove();
    this.rec = undefined;
    if (!this.words.length) return;
    // noms inconnus du modèle : remplacés par des mots qu'il connaît et qui sonnent pareil
    this.alias.clear();
    const known: string[] = [];
    for (const w of this.words) {
      if (!this.vocab || !this.vocabIdx || this.vocab.has(w)) { known.push(w); continue; }
      const alikes = soundAlikes(w, this.vocabIdx);
      for (const a of alikes) this.alias.set(a, w);
      this.onLog(`Détection locale : « ${w} » inconnu du modèle, remplacé par ${alikes.map((a) => `« ${a} »`).join(', ') || 'rien'}`);
    }
    // grammaire = prénoms + sons proches + mots courants + [unk] pour le reste
    const spot = [...known, ...this.alias.keys(), ...ROLL_CALL.filter((w) => !known.includes(w))];
    const others = (filler as string[]).filter((w) => !spot.includes(w));
    const rec = new this.model.KaldiRecognizer(RATE, JSON.stringify([...spot, ...others, '[unk]']));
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
    let hit = text.split(' ').find((w) => this.words.includes(w) || ROLL_CALL.includes(w));
    if (!hit) {
      const t = ` ${text} `;
      for (const [a, w] of this.alias) if (t.includes(` ${a} `)) { hit = w; break; }
    }
    if (!hit) return;
    this.firedThisUtterance = true;
    this.onHit(hit);
  }
}
