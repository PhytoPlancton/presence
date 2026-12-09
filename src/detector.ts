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
 * Renvoie la variante du prénom trouvée dans le texte, ou null.
 * Tolère une faute de transcription (1 lettre) sur les prénoms de 5 lettres et plus.
 * Les variantes de plusieurs mots (« Nicolas Martin ») sont cherchées telles quelles.
 */
export function findName(text: string, variants: string[]): string | null {
  const norm = ` ${normalize(text)} `;
  const words = norm.trim().split(' ');
  for (const raw of variants) {
    const v = normalize(raw);
    if (!v) continue;
    if (norm.includes(` ${v} `)) return raw;
    if (!v.includes(' ') && v.length >= 5 && words.some((w) => Math.abs(w.length - v.length) <= 1 && levenshtein(w, v) <= 1)) {
      return raw;
    }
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
  const same = (w: string | undefined, x: string) => w === x || (!!w && v.length === 1 && x.length >= 5 && Math.abs(w.length - x.length) <= 1 && levenshtein(w, x) <= 1);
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
