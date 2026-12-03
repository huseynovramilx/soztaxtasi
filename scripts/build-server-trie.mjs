#!/usr/bin/env node
/**
 * Compiles `public/dict/lexicon.json` (710,368 Azerbaijani word forms) into an aligned
 * binary BFS Trie snapshot (`server/assets/lexicon.trie.bin`) for <0.1 ms zero-copy
 * hydration inside Cloudflare Workers / Durable Objects.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const lexiconPath = resolve(rootDir, 'public/dict/lexicon.json');
const outPath = resolve(rootDir, 'server/assets/lexicon.trie.bin');

const AZ_LOWER_LETTERS = [
  'a', 'b', 'c', 'ç', 'd', 'e', 'ə', 'f',
  'g', 'ğ', 'h', 'x', 'ı', 'i', 'j', 'k',
  'q', 'l', 'm', 'n', 'o', 'ö', 'p', 'r',
  's', 'ş', 't', 'u', 'ü', 'v', 'y', 'z',
];

const LOWER_CHAR_TO_INDEX = new Map(AZ_LOWER_LETTERS.map((ch, idx) => [ch, idx]));

const t0 = performance.now();
const raw = JSON.parse(readFileSync(lexiconPath, 'utf-8'));
const lines = raw.words ? raw.words.split('\n') : [];
const n = lines.length;
const wordsIdx = new Array(n);
const tiers = new Uint8Array(n);

let prev = new Uint8Array(0);
let validCount = 0;

for (let i = 0; i < n; i++) {
  const line = lines[i];
  if (!line) continue;
  const shared = parseInt(line[0], 16);
  const tier = line.charCodeAt(1) - 48;
  const suffixLen = line.length - 2;
  const cur = new Uint8Array(shared + suffixLen);
  for (let k = 0; k < shared; k++) cur[k] = prev[k];
  for (let k = 0; k < suffixLen; k++) {
    cur[shared + k] = LOWER_CHAR_TO_INDEX.get(line[k + 2]) ?? 0;
  }
  wordsIdx[validCount] = cur;
  tiers[validCount] = tier;
  prev = cur;
  validCount++;
}

let capacity = Math.max(1024, Math.ceil(validCount * 2.1));
let childMask = new Uint32Array(capacity);
let firstChild = new Uint32Array(capacity);
let wordTier = new Uint8Array(capacity);
let qStart = new Int32Array(capacity);
let qEnd = new Int32Array(capacity);
let qDepth = new Uint8Array(capacity);

function ensureCapacity(needed) {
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
}

qStart[0] = 0;
qEnd[0] = validCount;
qDepth[0] = 0;
let head = 0;
let tail = 1;

while (head < tail) {
  let s = qStart[head];
  const e = qEnd[head];
  const d = qDepth[head];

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

const nodeCount = tail;
const totalBytes = 16 + nodeCount * 9;
const buffer = new ArrayBuffer(totalBytes);
const header = new DataView(buffer, 0, 16);
header.setUint32(0, 0x58545a53, true); // "SZTX"
header.setUint32(4, 1, true); // version 1
header.setUint32(8, validCount, true);
header.setUint32(12, nodeCount, true);

new Uint32Array(buffer, 16, nodeCount).set(childMask.subarray(0, nodeCount));
new Uint32Array(buffer, 16 + nodeCount * 4, nodeCount).set(firstChild.subarray(0, nodeCount));
new Uint8Array(buffer, 16 + nodeCount * 8, nodeCount).set(wordTier.subarray(0, nodeCount));

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, Buffer.from(buffer));

const elapsed = (performance.now() - t0).toFixed(0);
const mb = (totalBytes / 1048576).toFixed(2);
console.log(
  `[build-server-trie] Compiled ${validCount} words -> ${nodeCount} nodes (${mb} MiB) in ${elapsed} ms -> ${outPath}`,
);
