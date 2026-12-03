/**
 * AI Move Evaluator, Rack-Leave Heuristics, Difficulty Selector, and Player Hint Helper.
 */

import { AZ_VOWELS, createRng, type AzLetter, type RackTile } from '../core/alphabet';
import { BOARD_SIZE, BONUS_LAYOUT, RACK_SIZE, type BoardGrid } from '../core/board';
import type { AzDictionary, DifficultyTier } from '../core/dictionary';
import type { AiDifficulty, GameAction, GameState } from '../core/engine';
import { generateAllMoves, type GeneratedMove } from './movegen';

const LEAVE_WEIGHTS: Partial<Record<AzLetter | '*', number>> = {
  '*': 22.0,
  A: 3.4,
  Ə: 3.4,
  İ: 3.1,
  R: 2.8,
  N: 2.7,
  L: 2.5,
  D: 1.6,
  I: 1.5,
  M: 1.2,
  S: 1.2,
  T: 1.1,
  Y: 0.8,
  U: 0.6,
  E: 0.6,
  K: 0.5,
  B: 0.3,
  Q: -0.4,
  Ş: -0.4,
  Ü: -0.5,
  O: -0.5,
  V: -0.6,
  Z: -1.0,
  H: -1.1,
  C: -1.4,
  X: -1.5,
  Ç: -1.8,
  P: -1.8,
  G: -1.8,
  Ö: -2.2,
  F: -3.2,
  Ğ: -3.8,
  J: -5.0,
};

export function evaluateRackLeave(remainingRack: readonly RackTile[], bagCount: number): number {
  if (bagCount === 0) {
    // Endgame: reward shedding heavy tiles and using more tiles to go out first
    const unplayedPts = remainingRack.reduce((s, t) => s + (t.isBlank ? 0 : t.points), 0);
    return -unplayedPts * 1.4 - remainingRack.length * 2.2;
  }

  let val = 0;
  let vowels = 0;
  let consonants = 0;
  const counts = new Map<string, number>();

  for (const t of remainingRack) {
    val += LEAVE_WEIGHTS[t.letter] ?? 0;
    if (!t.isBlank) {
      if (AZ_VOWELS.has(t.letter as AzLetter)) vowels++;
      else consonants++;
      const prev = counts.get(t.letter) ?? 0;
      if (prev >= 1) {
        // Penalize duplicate letters on rack (especially rare ones)
        val -= prev * (t.points >= 3 ? 4.0 : 2.2);
      }
      counts.set(t.letter, prev + 1);
    }
  }

  if (remainingRack.length >= 4) {
    if (vowels === 0 || consonants === 0) val -= 8.5;
    else if (Math.abs(vowels - consonants) >= 4) val -= 4.0;
  }

  // Scale leave importance down slightly when the bag is nearly empty
  const bagScale = bagCount < 7 ? 0.55 : 1.0;
  return val * bagScale;
}

function evaluateBoardDefense(board: BoardGrid, move: GeneratedMove, bagCount: number): number {
  if (bagCount === 0) return 0;
  let penalty = 0;
  const dirs = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ];

  for (const p of move.placements) {
    const isVowel = AZ_VOWELS.has(p.assignedLetter);
    for (const [dr, dc] of dirs) {
      const nr = p.row + dr;
      const nc = p.col + dc;
      if (nr < 0 || nr >= BOARD_SIZE || nc < 0 || nc >= BOARD_SIZE) continue;
      if (board[nr][nc] !== null) continue;
      const b = BONUS_LAYOUT[nr][nc];
      if (b === '3S') {
        penalty -= isVowel ? 9.5 : 4.5;
      } else if (b === '2S') {
        penalty -= isVowel ? 3.5 : 1.5;
      }
    }
  }
  return penalty;
}

export function difficultyToTier(difficulty: AiDifficulty): DifficultyTier {
  if (difficulty === 'asan') return 1;
  if (difficulty === 'orta') return 2;
  return 3;
}

/**
 * Choose an action (PLAY_TILES, EXCHANGE_TILES, or PASS_TURN) for the AI player.
 */
export function chooseAiAction(
  state: GameState,
  dict: AzDictionary,
  difficulty: AiDifficulty = 'orta',
): { action: GameAction; chosenMove?: GeneratedMove; candidateCount: number } {
  const activePlayer = state.players[state.currentPlayerIndex];
  const maxTier = difficultyToTier(difficulty);
  const bagCount = state.bag.length;

  let moves = generateAllMoves(state.board, activePlayer.rack, dict, maxTier);

  // If restricted vocabulary found nothing on a tight board, fall back to Tier 2 so AI rarely deadlocks
  if (moves.length === 0 && maxTier === 1) {
    moves = generateAllMoves(state.board, activePlayer.rack, dict, 2);
  }

  const rng = createRng((state.rngSeed ^ (state.turnNumber * 2654435761)) >>> 0);

  if (moves.length > 0) {
    if (difficulty === 'asan') {
      // Friendly beginner bot: prefer short/moderate plays, avoid 7-tile bingos if alternatives exist
      const nonBingos = moves.filter((m) => m.placements.length < RACK_SIZE && !m.placements.some((p) => p.isBlank));
      const pool = nonBingos.length > 0 ? nonBingos : moves;
      pool.sort((a, b) => a.score - b.score);

      const lo = Math.floor(pool.length * 0.35);
      const hi = Math.max(lo, Math.min(pool.length - 1, Math.floor(pool.length * 0.65)));
      const pickIdx = lo + Math.floor(rng() * (hi - lo + 1));
      const chosen = pool[pickIdx];

      return {
        action: {
          type: 'PLAY_TILES',
          placements: chosen.placements.map((p) => ({
            tileId: p.tileId,
            row: p.row,
            col: p.col,
            assignedLetter: p.assignedLetter,
          })),
        },
        chosenMove: chosen,
        candidateCount: moves.length,
      };
    }

    if (difficulty === 'orta') {
      const scored = moves.map((m) => {
        const usedBlank = m.placements.some((p) => p.isBlank);
        const blankWastePenalty = usedBlank && m.score < 20 && bagCount > 0 ? -12 : 0;
        return {
          move: m,
          equity: m.score + 0.55 * evaluateRackLeave(m.remainingRack, bagCount) + blankWastePenalty,
        };
      });
      scored.sort((a, b) => a.equity - b.equity);

      const lo = Math.floor(scored.length * 0.74);
      const hi = Math.max(lo, Math.min(scored.length - 1, Math.floor(scored.length * 0.93)));
      const pickIdx = lo + Math.floor(rng() * (hi - lo + 1));
      const chosen = scored[pickIdx].move;

      return {
        action: {
          type: 'PLAY_TILES',
          placements: chosen.placements.map((p) => ({
            tileId: p.tileId,
            row: p.row,
            col: p.col,
            assignedLetter: p.assignedLetter,
          })),
        },
        chosenMove: chosen,
        candidateCount: moves.length,
      };
    }

    // 'cetin' — Master AI: full equity = score + rackLeave + boardDefense
    let bestMove = moves[0];
    let bestEquity = -Infinity;
    for (const m of moves) {
      const eq =
        m.score +
        evaluateRackLeave(m.remainingRack, bagCount) +
        evaluateBoardDefense(state.board, m, bagCount);
      if (eq > bestEquity) {
        bestEquity = eq;
        bestMove = m;
      }
    }

    // Strategic exchange check: if best move scores <= 6 pts, uses no rare tile dump, and bag >= 7
    if (bestMove.score <= 6 && bagCount >= RACK_SIZE) {
      const dumpIds = selectTilesToExchange(activePlayer.rack);
      if (dumpIds.length >= 3) {
        return {
          action: { type: 'EXCHANGE_TILES', tileIds: dumpIds },
          candidateCount: moves.length,
        };
      }
    }

    return {
      action: {
        type: 'PLAY_TILES',
        placements: bestMove.placements.map((p) => ({
          tileId: p.tileId,
          row: p.row,
          col: p.col,
          assignedLetter: p.assignedLetter,
        })),
      },
      chosenMove: bestMove,
      candidateCount: moves.length,
    };
  }

  // No playable word found: exchange if possible, otherwise pass
  if (bagCount >= RACK_SIZE && activePlayer.rack.length > 0) {
    const dumpIds = selectTilesToExchange(activePlayer.rack);
    if (dumpIds.length > 0) {
      return {
        action: { type: 'EXCHANGE_TILES', tileIds: dumpIds },
        candidateCount: 0,
      };
    }
  }

  return {
    action: { type: 'PASS_TURN' },
    candidateCount: 0,
  };
}

function selectTilesToExchange(rack: readonly RackTile[]): string[] {
  // Never exchange blanks; exchange lowest-synergy / duplicate letters first
  const candidates = rack
    .filter((t) => !t.isBlank)
    .map((t) => ({
      tile: t,
      keepScore: LEAVE_WEIGHTS[t.letter] ?? 0,
    }))
    .sort((a, b) => a.keepScore - b.keepScore);

  const count = Math.min(candidates.length, Math.max(2, Math.ceil(candidates.length * 0.6)));
  return candidates.slice(0, count).map((c) => c.tile.id);
}

/**
 * Return up to `limit` smart move suggestions for the human player ("İpucu" feature).
 */
export function getPlayerHints(
  state: GameState,
  dict: AzDictionary,
  limit: number = 3,
): GeneratedMove[] {
  const player = state.players[state.currentPlayerIndex];
  const moves = generateAllMoves(state.board, player.rack, dict, 3);
  moves.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aTierRank = dict.isValidWord(a.word, 1) ? 0 : dict.isValidWord(a.word, 2) ? 1 : 2;
    const bTierRank = dict.isValidWord(b.word, 1) ? 0 : dict.isValidWord(b.word, 2) ? 1 : 2;
    return aTierRank - bTierRank;
  });

  // Deduplicate by surface word so top 3 hints show distinct vocabulary ideas
  const picked: GeneratedMove[] = [];
  const seenWords = new Set<string>();
  for (const m of moves) {
    if (seenWords.has(m.word)) continue;
    seenWords.add(m.word);
    picked.push(m);
    if (picked.length >= limit) break;
  }
  return picked;
}
