/**
 * Lazy isolate-level singleton loader for the pre-compiled Azerbaijani BFS Trie
 * (`lexicon.trie.bin`, 710,368 words -> 9.98 MiB zero-copy typed arrays).
 *
 * Loaded via Cloudflare Workers Static Assets (`env.ASSETS`) only when a `PLAY_TILES`
 * move requires word validation, sharing a single read-only buffer across all
 * `GameRoomDO` instances in the same V8 isolate.
 */

import { AzDictionary } from '../../src/core/dictionary';

let cachedDictPromise: Promise<AzDictionary> | null = null;
let emptyFallbackDict: AzDictionary | null = null;

export function getServerDictionary(assets: Fetcher): Promise<AzDictionary> {
  if (!cachedDictPromise) {
    cachedDictPromise = (async () => {
      const res = await assets.fetch(new Request('https://assets.internal/lexicon.trie.bin'));
      if (!res.ok) {
        throw new Error(`Server lüğəti yüklənmədi (HTTP ${res.status}).`);
      }
      const buffer = await res.arrayBuffer();
      return AzDictionary.fromBinarySnapshot(buffer);
    })().catch((err) => {
      cachedDictPromise = null;
      throw err;
    });
  }
  return cachedDictPromise;
}

/** Lightweight empty dictionary for actions that never inspect lexicon words (PASS, EXCHANGE, RESIGN). */
export function getEmptyActionDictionary(): AzDictionary {
  if (!emptyFallbackDict) {
    emptyFallbackDict = AzDictionary.fromWordList([]);
  }
  return emptyFallbackDict;
}
