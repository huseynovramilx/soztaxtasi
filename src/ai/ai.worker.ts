/**
 * Background Web Worker for SözTaxtası AI move calculation and player hints.
 */

import { AzDictionary, type RawLexiconJson } from '../core/dictionary';
import type { AiDifficulty, GameAction, GameState } from '../core/engine';
import { chooseAiAction, getPlayerHints } from './evaluator';
import type { GeneratedMove } from './movegen';

export type AiWorkerRequest =
  | {
      type: 'INIT_DICT';
      requestId: number;
      lexicon: RawLexiconJson;
    }
  | {
      type: 'COMPUTE_AI_MOVE';
      requestId: number;
      state: GameState;
      difficulty: AiDifficulty;
    }
  | {
      type: 'COMPUTE_HINTS';
      requestId: number;
      state: GameState;
      limit?: number;
    };

export type AiWorkerResponse =
  | {
      type: 'DICT_READY';
      requestId: number;
      wordCount: number;
    }
  | {
      type: 'AI_MOVE_RESULT';
      requestId: number;
      action: GameAction;
      candidateCount: number;
      elapsedMs: number;
    }
  | {
      type: 'HINTS_RESULT';
      requestId: number;
      hints: GeneratedMove[];
      elapsedMs: number;
    }
  | {
      type: 'ERROR';
      requestId: number;
      message: string;
    };

let dictionary: AzDictionary | null = null;

self.onmessage = (event: MessageEvent<AiWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'INIT_DICT') {
      dictionary = AzDictionary.fromLexiconJson(msg.lexicon);
      const res: AiWorkerResponse = {
        type: 'DICT_READY',
        requestId: msg.requestId,
        wordCount: dictionary.wordCount,
      };
      self.postMessage(res);
      return;
    }

    if (!dictionary) {
      const err: AiWorkerResponse = {
        type: 'ERROR',
        requestId: msg.requestId,
        message: 'Lüğət hələ yüklənməyib.',
      };
      self.postMessage(err);
      return;
    }

    if (msg.type === 'COMPUTE_AI_MOVE') {
      const t0 = performance.now();
      const { action, candidateCount } = chooseAiAction(msg.state, dictionary, msg.difficulty);
      const res: AiWorkerResponse = {
        type: 'AI_MOVE_RESULT',
        requestId: msg.requestId,
        action,
        candidateCount,
        elapsedMs: Math.round(performance.now() - t0),
      };
      self.postMessage(res);
      return;
    }

    if (msg.type === 'COMPUTE_HINTS') {
      const t0 = performance.now();
      const hints = getPlayerHints(msg.state, dictionary, msg.limit ?? 3);
      const res: AiWorkerResponse = {
        type: 'HINTS_RESULT',
        requestId: msg.requestId,
        hints,
        elapsedMs: Math.round(performance.now() - t0),
      };
      self.postMessage(res);
    }
  } catch (e) {
    const err: AiWorkerResponse = {
      type: 'ERROR',
      requestId: msg.requestId,
      message: e instanceof Error ? e.message : String(e),
    };
    self.postMessage(err);
  }
};
