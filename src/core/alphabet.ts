/**
 * Azerbaijani 32-letter Latin alphabet, locale-exact casing, and 104-tile distribution
 * for SözTaxtası.
 */

export const AZ_LETTERS = [
  'A', 'B', 'C', 'Ç', 'D', 'E', 'Ə', 'F',
  'G', 'Ğ', 'H', 'X', 'I', 'İ', 'J', 'K',
  'Q', 'L', 'M', 'N', 'O', 'Ö', 'P', 'R',
  'S', 'Ş', 'T', 'U', 'Ü', 'V', 'Y', 'Z',
] as const;

export type AzLetter = (typeof AZ_LETTERS)[number];

export const AZ_LOWER_LETTERS = [
  'a', 'b', 'c', 'ç', 'd', 'e', 'ə', 'f',
  'g', 'ğ', 'h', 'x', 'ı', 'i', 'j', 'k',
  'q', 'l', 'm', 'n', 'o', 'ö', 'p', 'r',
  's', 'ş', 't', 'u', 'ü', 'v', 'y', 'z',
] as const;

export const AZ_VOWELS: ReadonlySet<AzLetter> = new Set([
  'A', 'E', 'Ə', 'I', 'İ', 'O', 'Ö', 'U', 'Ü',
]);

export const AZ_CONSONANTS: ReadonlySet<AzLetter> = new Set(
  AZ_LETTERS.filter((l) => !AZ_VOWELS.has(l)),
);

const LOWER_TO_UPPER: Record<string, AzLetter> = {};
const UPPER_TO_LOWER: Record<string, string> = {};

for (let idx = 0; idx < AZ_LETTERS.length; idx++) {
  const up = AZ_LETTERS[idx];
  const low = AZ_LOWER_LETTERS[idx];
  LOWER_TO_UPPER[low] = up;
  UPPER_TO_LOWER[up] = low;
}

const LOOKALIKE_REPLACEMENTS: Record<string, string> = {
  '\u04d9': 'ə', // Cyrillic small schwa -> Latin ə
  '\u04d8': 'Ə', // Cyrillic capital schwa -> Latin Ə
  '\u01dd': 'ə', // Turned e -> ə
  '\u018e': 'Ə', // Reversed E -> Ə
};

export function sanitizeAzText(input: string): string {
  const fixedDots = input.replace(/I\u0307/g, 'İ').replace(/i\u0307/g, 'i');
  const nfc = fixedDots.normalize('NFC');
  let out = '';
  for (const ch of nfc) {
    out += LOOKALIKE_REPLACEMENTS[ch] ?? ch;
  }
  return out;
}

/** Locale-accurate Azerbaijani uppercase (`i` -> `İ`, `ı` -> `I`, `ə` -> `Ə`). */
export function azUpper(input: string): string {
  const clean = sanitizeAzText(input);
  let out = '';
  for (const ch of clean) {
    out += LOWER_TO_UPPER[ch] ?? (UPPER_TO_LOWER[ch] ? ch : ch.toUpperCase());
  }
  return out;
}

/** Locale-accurate Azerbaijani lowercase (`İ` -> `i`, `I` -> `ı`, `Ə` -> `ə`). */
export function azLower(input: string): string {
  const clean = sanitizeAzText(input);
  let out = '';
  for (const ch of clean) {
    out += UPPER_TO_LOWER[ch] ?? (LOWER_TO_UPPER[ch] ? ch : ch.toLowerCase());
  }
  return out;
}

export function isAzLetter(ch: string): ch is AzLetter {
  return Object.prototype.hasOwnProperty.call(UPPER_TO_LOWER, ch);
}

export interface TileSpec {
  letter: AzLetter | '*'; // '*' denotes Blank / Joker tile
  count: number;
  points: number;
}

export const TILE_DISTRIBUTION: readonly TileSpec[] = [
  // 0 points — Blank / Joker (2 tiles)
  { letter: '*', count: 2, points: 0 },

  // 1 point — Core high-frequency letters (47 tiles)
  { letter: 'A', count: 10, points: 1 },
  { letter: 'Ə', count: 9, points: 1 },
  { letter: 'İ', count: 8, points: 1 },
  { letter: 'N', count: 7, points: 1 },
  { letter: 'R', count: 7, points: 1 },
  { letter: 'L', count: 6, points: 1 },

  // 2 points — High-medium frequency stems & suffixes (32 tiles)
  { letter: 'I', count: 5, points: 2 },
  { letter: 'D', count: 5, points: 2 },
  { letter: 'M', count: 4, points: 2 },
  { letter: 'S', count: 3, points: 2 },
  { letter: 'T', count: 3, points: 2 },
  { letter: 'Y', count: 3, points: 2 },
  { letter: 'U', count: 3, points: 2 },
  { letter: 'B', count: 2, points: 2 },
  { letter: 'E', count: 2, points: 2 },
  { letter: 'K', count: 2, points: 2 },

  // 3 points — Mid-frequency native phonemes (10 tiles)
  { letter: 'O', count: 2, points: 3 },
  { letter: 'Ü', count: 2, points: 3 },
  { letter: 'Q', count: 2, points: 3 },
  { letter: 'Ş', count: 2, points: 3 },
  { letter: 'V', count: 2, points: 3 },

  // 4 points — Lower-mid consonants (6 tiles)
  { letter: 'H', count: 2, points: 4 },
  { letter: 'Z', count: 2, points: 4 },
  { letter: 'C', count: 1, points: 4 },
  { letter: 'X', count: 1, points: 4 },

  // 5 points — Less common phonemes (4 tiles)
  { letter: 'Ç', count: 1, points: 5 },
  { letter: 'Ö', count: 1, points: 5 },
  { letter: 'G', count: 1, points: 5 },
  { letter: 'P', count: 1, points: 5 },

  // 7 points — Rare / restricted distribution (2 tiles)
  { letter: 'F', count: 1, points: 7 },
  { letter: 'Ğ', count: 1, points: 7 },

  // 10 points — Rarest letter (1 tile)
  { letter: 'J', count: 1, points: 10 },
] as const;

export const LETTER_POINTS: Readonly<Record<AzLetter | '*', number>> = Object.freeze(
  Object.fromEntries(TILE_DISTRIBUTION.map((t) => [t.letter, t.points])) as Record<
    AzLetter | '*',
    number
  >,
);

export const TOTAL_TILE_COUNT = TILE_DISTRIBUTION.reduce((acc, t) => acc + t.count, 0);

export interface RackTile {
  id: string;
  letter: AzLetter | '*';
  points: number;
  isBlank: boolean;
}

/** Deterministic Mulberry32 PRNG for reproducible bag draws and multiplayer readiness. */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createShuffledBag(seed: number = Date.now()): RackTile[] {
  const bag: RackTile[] = [];
  let seq = 1;
  for (const spec of TILE_DISTRIBUTION) {
    for (let i = 0; i < spec.count; i++) {
      bag.push({
        id: `tile-${seq++}`,
        letter: spec.letter,
        points: spec.points,
        isBlank: spec.letter === '*',
      });
    }
  }
  const rng = createRng(seed);
  for (let i = bag.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = bag[i];
    bag[i] = bag[j];
    bag[j] = tmp;
  }
  return bag;
}
