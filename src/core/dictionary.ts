/**
 * Ultra-compact 32-bit bitmask BFS Trie & Azerbaijani Lemma Resolver for SözTaxtası.
 *
 * Because the Azerbaijani Latin alphabet has exactly 32 letters (indices 0..31),
 * both Trie child edges and board perpendicular cross-check sets fit in a single
 * 32-bit integer (`Uint32Array`), enabling O(1) transitions and single-instruction
 * bitwise intersection during AI move generation and live pre-submit word checking.
 */

import { AZ_LETTERS, AZ_LOWER_LETTERS, azLower, azUpper, type AzLetter } from './alphabet';

export type DifficultyTier = 1 | 2 | 3; // 1 = Asan, 2 = Orta, 3 = Çətin (Full lexicon)

export interface RawLexiconJson {
  version: number;
  wordCount: number;
  lemmaCount: number;
  tierCounts: Record<string, number>;
  words: string; // newline-separated "<hexSharedLen><tierDigit><suffix>"
}

export interface RawLemmaMetaJson {
  lemmas: Record<string, string>; // "kitab": "isim|book"
  irregularRoots: Record<string, string>; // "ismi": "isim"
}

export interface WordExplanation {
  surfaceUpper: string;
  rootLower: string;
  rootUpper: string;
  posAz: string;
  gloss: string;
}

const UPPER_CHAR_TO_INDEX = new Map<string, number>();
const LOWER_CHAR_TO_INDEX = new Map<string, number>();

for (let i = 0; i < 32; i++) {
  UPPER_CHAR_TO_INDEX.set(AZ_LETTERS[i], i);
  LOWER_CHAR_TO_INDEX.set(AZ_LOWER_LETTERS[i], i);
}

export function letterToIndex(ch: string): number {
  const up = UPPER_CHAR_TO_INDEX.get(ch);
  if (up !== undefined) return up;
  const low = LOWER_CHAR_TO_INDEX.get(ch);
  return low !== undefined ? low : -1;
}

export function indexToLetter(idx: number): AzLetter {
  return AZ_LETTERS[idx];
}

/** Fast 32-bit population count (SWAR algorithm). */
export function popcount32(x: number): number {
  let v = x >>> 0;
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Count set bits strictly below `bitIndex` (0..31). */
export function countBitsBelow(mask: number, bitIndex: number): number {
  if (bitIndex <= 0) return 0;
  const lowerMask = 0x7fffffff >>> (31 - bitIndex);
  return popcount32(mask & lowerMask);
}

export class AzDictionary {
  readonly childMask: Uint32Array;
  readonly firstChild: Uint32Array;
  readonly wordTier: Uint8Array;
  readonly wordCount: number;

  private lemmaMap: Map<string, string> | null = null;
  private irregularRootMap: Map<string, string> | null = null;

  private constructor(
    childMask: Uint32Array,
    firstChild: Uint32Array,
    wordTier: Uint8Array,
    wordCount: number,
  ) {
    this.childMask = childMask;
    this.firstChild = firstChild;
    this.wordTier = wordTier;
    this.wordCount = wordCount;
  }

  /**
   * Build a level-order (BFS) bitmask-compressed Trie from sorted front-coded lexicon JSON.
   */
  static fromLexiconJson(raw: RawLexiconJson): AzDictionary {
    const lines = raw.words ? raw.words.split('\n') : [];
    const n = lines.length;
    const wordsIdx: Uint8Array[] = new Array(n);
    const tiers = new Uint8Array(n);

    let prev = new Uint8Array(0);
    let validCount = 0;

    for (let i = 0; i < n; i++) {
      const line = lines[i];
      if (!line) continue;
      const shared = parseInt(line[0], 16);
      const tier = line.charCodeAt(1) - 48; // '1' -> 1, '2' -> 2, '3' -> 3
      const suffixLen = line.length - 2;
      const cur = new Uint8Array(shared + suffixLen);
      for (let k = 0; k < shared; k++) cur[k] = prev[k];
      for (let k = 0; k < suffixLen; k++) {
        const idx = LOWER_CHAR_TO_INDEX.get(line[k + 2]);
        cur[shared + k] = idx !== undefined ? idx : 0;
      }
      wordsIdx[validCount] = cur;
      tiers[validCount] = tier;
      prev = cur;
      validCount++;
    }

    // BFS over sorted word intervals [start, end) at depth `d`
    // Estimate capacity (~2.2 nodes per sorted word on average)
    let capacity = Math.max(1024, Math.ceil(validCount * 2.1));
    let childMask = new Uint32Array(capacity);
    let firstChild = new Uint32Array(capacity);
    let wordTier = new Uint8Array(capacity);

    let qStart = new Int32Array(capacity);
    let qEnd = new Int32Array(capacity);
    let qDepth = new Uint8Array(capacity);

    const ensureCapacity = (needed: number) => {
      if (needed <= capacity) return;
      while (capacity < needed) capacity = Math.ceil(capacity * 1.5);
      const nextMask = new Uint32Array(capacity);
      nextMask.set(childMask);
      childMask = nextMask;

      const nextFirst = new Uint32Array(capacity);
      nextFirst.set(firstChild);
      firstChild = nextFirst;

      const nextTier = new Uint8Array(capacity);
      nextTier.set(wordTier);
      wordTier = nextTier;

      const nextQS = new Int32Array(capacity);
      nextQS.set(qStart);
      qStart = nextQS;

      const nextQE = new Int32Array(capacity);
      nextQE.set(qEnd);
      qEnd = nextQE;

      const nextQD = new Uint8Array(capacity);
      nextQD.set(qDepth);
      qDepth = nextQD;
    };

    // Root node = 0
    qStart[0] = 0;
    qEnd[0] = validCount;
    qDepth[0] = 0;
    let head = 0;
    let tail = 1;

    while (head < tail) {
      let s = qStart[head];
      const e = qEnd[head];
      const d = qDepth[head];

      // If the first word in [s, e) terminates right at depth `d`, record its tier
      if (s < e && wordsIdx[s].length === d) {
        wordTier[head] = tiers[s];
        s++;
      }

      if (s < e) {
        ensureCapacity(tail + 32);
        firstChild[head] = tail;
        let mask = 0;
        let p = s;
        while (p < e) {
          const ch = wordsIdx[p][d];
          let q = p + 1;
          while (q < e && wordsIdx[q][d] === ch) q++;
          mask = (mask | (1 << ch)) >>> 0;
          qStart[tail] = p;
          qEnd[tail] = q;
          qDepth[tail] = d + 1;
          tail++;
          p = q;
        }
        childMask[head] = mask;
      }
      head++;
    }

    return new AzDictionary(
      childMask.slice(0, tail),
      firstChild.slice(0, tail),
      wordTier.slice(0, tail),
      validCount,
    );
  }

  /** Build directly from an array of words (handy for unit tests). */
  static fromWordList(words: readonly string[], defaultTier: DifficultyTier = 1): AzDictionary {
    const sorted = Array.from(new Set(words.map((w) => azLower(w).trim()).filter(Boolean))).sort(
      (a, b) => {
        const minLen = Math.min(a.length, b.length);
        for (let i = 0; i < minLen; i++) {
          const diff = letterToIndex(a[i]) - letterToIndex(b[i]);
          if (diff !== 0) return diff;
        }
        return a.length - b.length;
      },
    );
    const lines: string[] = [];
    let prev = '';
    for (const w of sorted) {
      let sh = 0;
      const maxSh = Math.min(prev.length, w.length, 15);
      while (sh < maxSh && prev[sh] === w[sh]) sh++;
      lines.push(`${sh.toString(16)}${defaultTier}${w.slice(sh)}`);
      prev = w;
    }
    return AzDictionary.fromLexiconJson({
      version: 1,
      wordCount: sorted.length,
      lemmaCount: sorted.length,
      tierCounts: { [String(defaultTier)]: sorted.length },
      words: lines.join('\n'),
    });
  }

  /**
   * Serialize the compiled BFS Trie into a 4-byte-aligned binary snapshot (`SZTX` v1)
   * so serverless isolates (Cloudflare Workers / Durable Objects) can hydrate 710k+ words
   * with zero-copy typed array views in < 0.1 ms CPU.
   */
  toBinarySnapshot(): ArrayBuffer {
    const nodeCount = this.childMask.length;
    const totalBytes = 16 + nodeCount * 9;
    const buffer = new ArrayBuffer(totalBytes);
    const header = new DataView(buffer, 0, 16);
    header.setUint32(0, 0x58545a53, true); // "SZTX"
    header.setUint32(4, 1, true); // format version 1
    header.setUint32(8, this.wordCount, true);
    header.setUint32(12, nodeCount, true);

    new Uint32Array(buffer, 16, nodeCount).set(this.childMask);
    new Uint32Array(buffer, 16 + nodeCount * 4, nodeCount).set(this.firstChild);
    new Uint8Array(buffer, 16 + nodeCount * 8, nodeCount).set(this.wordTier);
    return buffer;
  }

  /**
   * Hydrate an `AzDictionary` directly from a pre-compiled `SZTX` v1 binary `ArrayBuffer`
   * using zero-copy `Uint32Array` / `Uint8Array` views.
   */
  static fromBinarySnapshot(buffer: ArrayBuffer): AzDictionary {
    if (buffer.byteLength < 16) {
      throw new Error('Lüğət ikili faylı natamamdır.');
    }
    const header = new DataView(buffer, 0, 16);
    const magic = header.getUint32(0, true);
    const version = header.getUint32(4, true);
    const wordCount = header.getUint32(8, true);
    const nodeCount = header.getUint32(12, true);

    if (magic !== 0x58545a53 || version !== 1) {
      throw new Error('Lüğət ikili faylının formatı uyğun deyil.');
    }
    const expectedBytes = 16 + nodeCount * 9;
    if (buffer.byteLength !== expectedBytes) {
      throw new Error('Lüğət ikili faylının ölçüsü zədələnib.');
    }

    const childMask = new Uint32Array(buffer, 16, nodeCount);
    const firstChild = new Uint32Array(buffer, 16 + nodeCount * 4, nodeCount);
    const wordTier = new Uint8Array(buffer, 16 + nodeCount * 8, nodeCount);
    return new AzDictionary(childMask, firstChild, wordTier, wordCount);
  }

  /** Transition from `node` via letter index `0..31`, returning `-1` if absent. */
  step(node: number, letterIdx: number): number {
    const mask = this.childMask[node];
    if (((mask >>> letterIdx) & 1) === 0) return -1;
    return this.firstChild[node] + countBitsBelow(mask, letterIdx);
  }

  /** Check whether `word` is valid within `maxTier` (default `3` = full dictionary). */
  isValidWord(word: string, maxTier: DifficultyTier = 3): boolean {
    if (word.length < 2 || word.length > 15) return false;
    let node = 0;
    for (let i = 0; i < word.length; i++) {
      const idx = letterToIndex(word[i]);
      if (idx < 0) return false;
      node = this.step(node, idx);
      if (node < 0) return false;
    }
    const t = this.wordTier[node];
    return t > 0 && t <= maxTier;
  }

  /** Return the 32-bit bitmask of letters X such that `prefix + X + suffix` is a valid word. */
  computeCrossCheckMask(prefix: string, suffix: string, maxTier: DifficultyTier = 3): number {
    if (!prefix && !suffix) return 0xffffffff;
    let node = 0;
    for (let i = 0; i < prefix.length; i++) {
      const idx = letterToIndex(prefix[i]);
      if (idx < 0) return 0;
      node = this.step(node, idx);
      if (node < 0) return 0;
    }

    let validMask = 0;
    const candidates = this.childMask[node];
    if (candidates === 0) return 0;

    for (let letterIdx = 0; letterIdx < 32; letterIdx++) {
      if (((candidates >>> letterIdx) & 1) === 0) continue;
      let cur = this.firstChild[node] + countBitsBelow(candidates, letterIdx);
      let ok = true;
      for (let j = 0; j < suffix.length; j++) {
        const sIdx = letterToIndex(suffix[j]);
        if (sIdx < 0) {
          ok = false;
          break;
        }
        cur = this.step(cur, sIdx);
        if (cur < 0) {
          ok = false;
          break;
        }
      }
      if (ok) {
        const t = this.wordTier[cur];
        if (t > 0 && t <= maxTier) {
          validMask = (validMask | (1 << letterIdx)) >>> 0;
        }
      }
    }
    return validMask;
  }

  attachLemmaMetadata(meta: RawLemmaMetaJson): void {
    this.lemmaMap = new Map(Object.entries(meta.lemmas));
    this.irregularRootMap = new Map(Object.entries(meta.irregularRoots));
  }

  hasLemmaMetadata(): boolean {
    return this.lemmaMap !== null;
  }

  /** Resolve a played surface word (e.g. "ÇÖRƏYİM") to its base lemma and meaning. */
  explainWord(word: string): WordExplanation | null {
    const low = azLower(word);
    if (!this.isValidWord(low)) return null;

    if (!this.lemmaMap) {
      return {
        surfaceUpper: azUpper(low),
        rootLower: low,
        rootUpper: azUpper(low),
        posAz: 'söz',
        gloss: '',
      };
    }

    let root = this.irregularRootMap?.get(low);
    if (!root) {
      if (this.lemmaMap.has(low)) {
        root = low;
      } else {
        // Search longest matching stem prefix, accounting for q<->ğ, k<->y, and verb -maq/-mək
        for (let len = low.length - 1; len >= 2; len--) {
          const pref = low.slice(0, len);
          if (this.lemmaMap.has(pref)) {
            root = pref;
            break;
          }
          if (pref.endsWith('ğ')) {
            const hardQ = `${pref.slice(0, -1)}q`;
            if (this.lemmaMap.has(hardQ)) {
              root = hardQ;
              break;
            }
          }
          if (pref.endsWith('y')) {
            const hardK = `${pref.slice(0, -1)}k`;
            if (this.lemmaMap.has(hardK)) {
              root = hardK;
              break;
            }
          }
          const infBack = `${pref}maq`;
          if (this.lemmaMap.has(infBack)) {
            root = infBack;
            break;
          }
          const infFront = `${pref}mək`;
          if (this.lemmaMap.has(infFront)) {
            root = infFront;
            break;
          }
        }
      }
    }

    const finalRoot = root ?? low;
    const rawInfo = this.lemmaMap.get(finalRoot) ?? 'söz';
    const pipeIdx = rawInfo.indexOf('|');
    const posAz = pipeIdx >= 0 ? rawInfo.slice(0, pipeIdx) : rawInfo;
    const gloss = pipeIdx >= 0 ? rawInfo.slice(pipeIdx + 1) : '';

    return {
      surfaceUpper: azUpper(low),
      rootLower: finalRoot,
      rootUpper: azUpper(finalRoot),
      posAz,
      gloss,
    };
  }
}
