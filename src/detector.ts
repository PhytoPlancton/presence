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

/** Choisit un élément au hasard en évitant si possible le précédent. */
export function pickDifferent<T>(items: T[], last: T | undefined, rand = Math.random): T | undefined {
  if (items.length === 0) return undefined;
  const pool = items.length > 1 ? items.filter((x) => x !== last) : items;
  return pool[Math.floor(rand() * pool.length)];
}
