// Logique pure (sans Electron ni réseau) : repérer le prénom dans une phrase transcrite.

/** minuscules, sans accents ni ponctuation, espaces simples */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

/**
 * Clé de prononciation française approximative (« Monniot », « Monnio », « Moniau » → « monio »).
 * Sert à rapprocher un nom de famille rare de ce que la transcription ou la détection locale en font.
 */
export function phon(word: string): string {
  let w = normalize(word).replace(/[^a-z]/g, '');
  if (!w) return '';
  for (const [a, b] of [['eaux', 'o'], ['eau', 'o'], ['aux', 'o'], ['au', 'o'], ['ph', 'f'], ['qu', 'k'], ['gn', 'ni'], ['sch', 'S'], ['ch', 'S'],
    ['ou', 'U'], ['oi', 'wa'], ['oy', 'wai'], ['ai', 'E'], ['ei', 'E'], ['y', 'i']] as const) w = w.split(a).join(b);
  w = w.replace(/(er|ez|et|es)$/, 'E').replace(/([aeiouEU])[tdsxzp]+$/, '$1');
  if (w.length > 2) w = w.replace(/e$/, '');
  w = w.replace(/c(?=[eiE])/g, 's').replace(/c/g, 'k').replace(/g(?=[eiE])/g, 'j')
    .replace(/([aeiouEU])s(?=[aeiouEU])/g, '$1z').replace(/(.)\1+/g, '$1').replace(/h/g, '')
    .replace(/e(?=[^aeiouEU]{2})/g, 'E');
  return w;
}

/**
 * Les variantes telles quelles, puis chaque mot des variantes de plusieurs mots :
 * avec « Nicolas Monniot » dans la liste, on t'appelle aussi « Monniot ? ».
 */
export function expandVariants(variants: string[]): string[] {
  const out = variants.filter((v) => normalize(v));
  for (const v of variants) {
    const ws = normalize(v).split(' ');
    if (ws.length > 1) for (const w of ws) if (w.length >= 3 && !out.some((o) => normalize(o) === w)) out.push(w);
  }
  return out;
}

/** même mot, à une faute près (mots de 5 lettres et plus) ou même prononciation */
function sameWord(w: string | undefined, x: string): boolean {
  if (!w) return false;
  if (w === x) return true;
  if (x.length >= 5 && Math.abs(w.length - x.length) <= 1 && levenshtein(w, x) <= 1) return true;
  const k = phon(x);
  return k.length >= 4 && phon(w) === k;
}

/**
 * Renvoie la variante du prénom trouvée dans le texte, ou null.
 * Tolère une faute de transcription (1 lettre) sur les prénoms de 5 lettres et plus.
 * Les variantes de plusieurs mots (« Nicolas Martin ») sont cherchées telles quelles.
 */
export function findName(text: string, variants: string[]): string | null {
  const norm = ` ${normalize(text)} `;
  const words = norm.trim().split(' ');
  const all = expandVariants(variants);
  for (const raw of all) {
    const v = normalize(raw);
    if (norm.includes(` ${v} `)) return raw;
  }
  for (const raw of all) {
    const v = normalize(raw);
    if (!v.includes(' ') && words.some((w) => sameWord(w, v))) return raw;
  }
  return null;
}

/**
 * Vrai si la phrase n'est qu'une énumération de plusieurs variantes du prénom (« Nicolas, Nico. »).
 * Personne n'appelle quelqu'un ainsi : c'est typiquement une hallucination de la transcription.
 */
export function isNameList(text: string, variants: string[]): boolean {
  const vs = variants.map(normalize).filter(Boolean);
  let rest = ` ${normalize(text)} `;
  let found = 0;
  // retire les variantes les plus longues d'abord (« nicolas martin » avant « nicolas »)
  for (const v of [...vs].sort((a, b) => b.length - a.length)) {
    while (rest.includes(` ${v} `)) { rest = rest.replace(` ${v} `, ' '); found++; }
  }
  return found >= 2 && rest.trim() === '';
}

/** mots de remplissage tolérés avant le prénom (« Ok, Nicolas… », « Bon, Nicolas… ») */
const FILLERS = new Set(['ok', 'okay', 'bon', 'alors', 'et', 'euh', 'oui', 'donc', 'bah', 'ben', 'eh', 'hey', 'allo', 'du', 'coup']);
/** ce qui peut suivre le prénom dans un simple appel de présence */
const CALL_TAILS = [
  '', 'tu es la', 't es la', 'tes la', 'tu es toujours la', 't es toujours la', 'tes toujours la', 'es tu la', 'tu es bien la',
  'tu nous entends', 'tu m entends', 'tu nous entends bien', 'tu m entends bien', 'tu es avec nous', 't es avec nous', 'tes avec nous',
  'tu es toujours avec nous', 'tu es present', 'present', 'tu es la aussi', 'tu es parmi nous', 'tu es connecte', 't es la toi', 'tu es la toi',
  'vous etes la', 'vous m entendez', 'vous nous entendez', 'est ce que tu es la', 'est ce que tu nous entends',
].map((t) => t.split(' ').filter(Boolean));

/**
 * Vrai si la dernière phrase est un simple appel de présence (« Nicolas ? », « Ok, Nicolas, tu es là ? »).
 * Sert de raccourci : pas besoin d'attendre le classifieur (~1 s) pour ces cas sans ambiguïté.
 */
export function isSimpleCall(text: string, name: string): boolean {
  const v = normalize(name).split(' ').filter(Boolean);
  if (!v.length) return false;
  // dernière phrase qui contient le prénom
  // même tolérance que findName : une faute de transcription sur les prénoms de 5 lettres et plus
  const same = (w: string | undefined, x: string) => w === x || (v.length === 1 && sameWord(w, x));
  const findAt = (ws: string[]) => ws.findIndex((_, i) => v.every((x, k) => same(ws[i + k], x)));
  const sentences = text.split(/[.!?…]+/).map(normalize).filter(Boolean);
  const last = [...sentences].reverse().find((s) => findAt(s.split(' ')) >= 0);
  if (!last) return false;
  let words = last.split(' ');
  const at = findAt(words);
  if (at < 0 || !words.slice(0, at).every((w) => FILLERS.has(w))) return false;
  words = words.slice(at + v.length);
  // la phrase suivante peut aussi être la suite de l'appel (« Nicolas ? Tu nous entends ? »)
  const idx = sentences.lastIndexOf(last);
  const tail = [...words, ...sentences.slice(idx + 1).join(' ').split(' ').filter(Boolean)];
  return CALL_TAILS.some((t) => t.length === tail.length && t.every((w, i) => tail[i] === w));
}

/** Choisit un élément au hasard en évitant si possible le précédent. */
export function pickDifferent<T>(items: T[], last: T | undefined, rand = Math.random): T | undefined {
  if (items.length === 0) return undefined;
  const pool = items.length > 1 ? items.filter((x) => x !== last) : items;
  return pool[Math.floor(rand() * pool.length)];
}

/** index « prononciation → mots » d'un vocabulaire (celui du modèle de détection locale) */
export function phonIndex(vocab: string[]): Map<string, string[]> {
  const idx = new Map<string, string[]>();
  for (const v of vocab) {
    if (!/^[a-zàâçéèêëîïôûùüÿœ-]+$/.test(v)) continue;
    const k = phon(v);
    if (!k) continue;
    const l = idx.get(k);
    if (l) l.push(v); else idx.set(k, [v]);
  }
  return idx;
}

/**
 * Pour un nom absent du vocabulaire de la détection locale (« monniot ») : des mots ou paires de mots
 * qu'elle connaît et qui se prononcent pareil (« mon io », « monnier », « monnot »…). Au plus `max`.
 */
export function soundAlikes(word: string, idx: Map<string, string[]>, max = 8): string[] {
  const k = phon(word);
  if (k.length < 3) return [];
  const out: string[] = [];
  const add = (p: string) => { if (out.length < max && !out.includes(p)) out.push(p); };
  for (const w of (idx.get(k) ?? []).slice(0, 3)) add(w);
  for (let i = 2; i <= k.length - 2; i++) {
    const a = idx.get(k.slice(0, i)), b = idx.get(k.slice(i));
    if (a && b) add(`${a[0]} ${b[0]}`);
  }
  if (k.length >= 4) {
    const near: [string, number][] = [];
    for (const key of idx.keys()) {
      if (key === k || Math.abs(key.length - k.length) > 1 || levenshtein(key, k) > 1) continue;
      near.push([key, Math.abs(key.length - k.length) + (key[0] === k[0] ? 0 : 2)]);
    }
    near.sort((x, y) => x[1] - y[1]);
    for (const [key] of near) add(idx.get(key)![0]);
  }
  return out;
}

/**
 * Vrai si l'extrait ressemble à l'appel de la classe (sans ton nom) : « je fais l'appel »,
 * ou des élèves qui répondent « présent(e) ». Pas « le présent de l'indicatif ».
 */
export function isRollCall(text: string): boolean {
  const n = ` ${normalize(text)} `;
  if (/ (fais|fait|faire|fasse|commence|commencer) l appel /.test(n)) return true;
  if (/ l appel (est|commence|maintenant) /.test(n)) return true;
  const words = n.trim().split(' ');
  return words.some((w, i) => (w === 'present' || w === 'presente') && !['le', 'au', 'du', 'un', 'ce', 'temps', 'a', 'de'].includes(words[i - 1] ?? ''));
}
