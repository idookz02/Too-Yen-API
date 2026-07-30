/**
 * Maps names detected in a photo onto master-data rows (decision 2026-07-29).
 *
 * Pure — no db access. The caller loads the whole master table once (77
 * ingredients / 24 equipment) and matches in memory, which is both faster than
 * the previous per-name round-trips and the only practical way to run the
 * normalisation rules below.
 *
 * Two stages, deliberately narrow:
 *
 *  1. **Normalised exact.** Case, spacing, punctuation and a trailing plural
 *     are stripped, then the keys must be equal. `egg` = `Egg` = `Eggs`, so a
 *     photo of eggs resolves to *both* master rows (the real table carries the
 *     duplicate pair Egg/Eggs, and likewise Onion/Onions). Crucially `Rice`
 *     does **not** reach `Sushi Rice` or `Rice Noodles` — different keys.
 *  2. **Reverse containment, at word boundaries.** Only when stage 1 finds
 *     nothing: the master name has to appear as a run of whole words inside
 *     the detected name, so "Chicken Egg" → `Egg` and "Ground Black Pepper" →
 *     `Black Pepper`. The longest master name wins, so "Brown Rice" resolves
 *     to `Rice` and not to `Ice`.
 *
 * The opposite direction — master name *contains* the detected name, which is
 * what the pre-2026-07-29 `ILIKE %term%` did — is exactly what over-matches:
 * it turns "Rice" into three unrelated rows and "Milk" into `Coconut milk`,
 * inflating the pantry-match numerator with things the user never had.
 */

export type MasterRow = { id: number; name: string };

/** Normalised name → every row sharing it (that is how Egg/Eggs both surface). */
export type MasterIndex = Map<string, MasterRow[]>;

/**
 * Order matters: the `-es` rule has to see `dishes` before the bare `-s` rule
 * turns it into `dishe`. The final rule refuses to strip after `s` or `u`,
 * which is what keeps `glass` whole and stops real ingredients like `hummus`,
 * `asparagus` and `citrus` from becoming `hummu`.
 */
const PLURAL_RULES: [RegExp, string][] = [
  [/ies$/, "y"],
  [/(ch|sh|s|x|z)es$/, "$1"],
  [/oes$/, "o"],
  [/([^su])s$/, "$1"],
];

const singularize = (word: string): string => {
  for (const [pattern, replacement] of PLURAL_RULES) {
    if (pattern.test(word)) return word.replace(pattern, replacement);
  }
  return word;
};

/**
 * lowercase + collapse whitespace + drop punctuation, then singularise the
 * last word only ("Rice Noodles" → "rice noodle").
 *
 * The punctuation class keeps `\p{M}` as well as `\p{L}`: Thai tone marks and
 * vowel signs are combining marks, not letters, so dropping them would shred
 * "ไข่ไก่" into "ไข ไก". Master data is English-only today, which is why the
 * `th` half of a detection currently never matches — this keeps it correct
 * for when Thai names land.
 */
export const normalizeName = (raw: string): string => {
  const words = raw
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const last = words.length - 1;
  if (last < 0) return "";
  words[last] = singularize(words[last]!);
  return words.join(" ");
};

export const buildMasterIndex = (rows: MasterRow[]): MasterIndex => {
  const index: MasterIndex = new Map();
  for (const row of rows) {
    const key = normalizeName(row.name);
    if (!key) continue;
    const bucket = index.get(key);
    if (bucket) bucket.push(row);
    else index.set(key, [row]);
  }
  return index;
};

/** Do `needle`'s words appear as a contiguous run inside `haystack`'s? */
const containsWordRun = (haystack: string[], needle: string[]): boolean => {
  if (needle.length > haystack.length) return false;
  for (let start = 0; start <= haystack.length - needle.length; start++) {
    if (needle.every((word, i) => haystack[start + i] === word)) return true;
  }
  return false;
};

/**
 * Resolve one detected thing to master rows, trying each candidate name (we
 * get English + Thai from the vision model). Stage 1 is tried across *every*
 * candidate before stage 2 is tried at all, so a weaker fallback hit on the
 * first name can't beat an exact hit on the second.
 */
export const matchName = (index: MasterIndex, candidates: string[]): MasterRow[] => {
  const keys = candidates.map(normalizeName).filter(Boolean);

  for (const key of keys) {
    const exact = index.get(key);
    if (exact) return exact;
  }

  for (const key of keys) {
    const words = key.split(" ");
    let best: string | null = null;
    for (const candidate of index.keys()) {
      const candidateWords = candidate.split(" ");
      if (!containsWordRun(words, candidateWords)) continue;
      // most specific wins: more words first, then the longer string
      const bestWords = best?.split(" ").length ?? 0;
      if (
        candidateWords.length > bestWords ||
        (best !== null && candidateWords.length === bestWords && candidate.length > best.length)
      ) {
        best = candidate;
      }
    }
    if (best) return index.get(best)!;
  }

  return [];
};

/** Every detected name resolved and pooled, deduped by id, detection order kept. */
export const matchDetected = (
  index: MasterIndex,
  detected: { th: string; en: string }[],
): MasterRow[] => {
  const out: MasterRow[] = [];
  const seen = new Set<number>();
  for (const item of detected) {
    // English first — master data is English-only today
    for (const row of matchName(index, [item.en, item.th])) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
    }
  }
  return out;
};
