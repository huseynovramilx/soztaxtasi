/**
 * Server-authoritative state redaction & client-side unseen tile derivation for SözTaxtası.
 *
 * Guarantees that online clients NEVER receive `state.bag`, `state.rngSeed`, or the
 * opponent's `rack` tiles over the wire while `status === 'playing'`.
 */

import { TILE_DISTRIBUTION, type AzLetter, type RackTile } from './alphabet';
import { BOARD_SIZE, cloneBoard, type BoardGrid } from './board';
import type { EndgameSummary, GameState, MoveHistoryEntry } from './engine';

export interface ScopedPlayerSummary {
  id: string;
  name: string;
  score: number;
  rackCount: number;
}

export interface PlayerScopedGameState {
  gameId: string;
  roomCode: string;
  mode: 'online';
  myPlayerIndex: 0 | 1;
  board: BoardGrid;
  bagCount: number;
  myRack: RackTile[];
  players: [ScopedPlayerSummary, ScopedPlayerSummary];
  currentPlayerIndex: 0 | 1;
  turnNumber: number;
  consecutiveScorelessTurns: number;
  moveHistory: MoveHistoryEntry[];
  status: 'playing' | 'finished';
  endgame?: EndgameSummary;
  lastMoveCoords: { row: number; col: number }[];
}

/**
 * Project the authoritative server `GameState` into a cheat-proof view scoped to `seatIndex`.
 * Strips `bag`, `rngSeed`, and the opponent's `rack` tiles; includes `endgame` (with remaining
 * rack letters) strictly when `state.status === 'finished'`.
 */
export function redactGameStateForSeat(
  state: GameState,
  seatIndex: 0 | 1,
  roomCode: string,
): PlayerScopedGameState {
  const p0 = state.players[0];
  const p1 = state.players[1];

  const scoped: PlayerScopedGameState = {
    gameId: state.gameId,
    roomCode,
    mode: 'online',
    myPlayerIndex: seatIndex,
    board: cloneBoard(state.board),
    bagCount: state.bag.length,
    myRack: state.players[seatIndex].rack.map((t) => ({ ...t })),
    players: [
      {
        id: p0.id,
        name: p0.name,
        score: p0.score,
        rackCount: p0.rack.length,
      },
      {
        id: p1.id,
        name: p1.name,
        score: p1.score,
        rackCount: p1.rack.length,
      },
    ],
    currentPlayerIndex: state.currentPlayerIndex,
    turnNumber: state.turnNumber,
    consecutiveScorelessTurns: state.consecutiveScorelessTurns,
    moveHistory: state.moveHistory.map((m) => ({
      ...m,
      words: m.words ? m.words.map((w) => ({ ...w })) : undefined,
    })),
    status: state.status,
    lastMoveCoords: state.lastMoveCoords.map((c) => ({ row: c.row, col: c.col })),
  };

  if (state.status === 'finished' && state.endgame) {
    scoped.endgame = {
      reason: state.endgame.reason,
      winnerId: state.endgame.winnerId,
      adjustments: state.endgame.adjustments.map((adj) => ({
        ...adj,
        remainingLetters: [...adj.remainingLetters],
      })),
    };
  }

  return scoped;
}

/**
 * Compute unseen tile counts (`bag + opponentRack`) purely from public board tiles and the
 * viewer's own rack: `TILE_DISTRIBUTION - committedBoardTiles - viewerRack`.
 *
 * Blank/Joker tiles committed on the board have `cell.isBlank === true` and `cell.letter`
 * set to their chosen letter, so they must decrement `'*'`, never `cell.letter`.
 */
export function computeUnseenTileCounts(
  board: BoardGrid,
  viewerRack: readonly RackTile[],
): { counts: Map<AzLetter | '*', number>; totalUnseen: number } {
  const counts = new Map<AzLetter | '*', number>();
  for (const spec of TILE_DISTRIBUTION) {
    counts.set(spec.letter, spec.count);
  }

  for (let r = 0; r < BOARD_SIZE; r++) {
    const row = board[r];
    if (!row) continue;
    for (let c = 0; c < BOARD_SIZE; c++) {
      const cell = row[c];
      if (!cell) continue;
      const key: AzLetter | '*' = cell.isBlank ? '*' : cell.letter;
      counts.set(key, Math.max(0, (counts.get(key) ?? 0) - 1));
    }
  }

  for (const tile of viewerRack) {
    const key: AzLetter | '*' = tile.isBlank ? '*' : tile.letter;
    counts.set(key, Math.max(0, (counts.get(key) ?? 0) - 1));
  }

  let totalUnseen = 0;
  for (const val of counts.values()) {
    totalUnseen += val;
  }

  return { counts, totalUnseen };
}

/**
 * Reconcile a client's local rack tile order with a fresh `myRack` snapshot from the server,
 * preserving the player's shuffled/arranged order for retained tiles and appending newly drawn tiles.
 */
export function reconcileRackOrder(
  serverRack: readonly RackTile[],
  localOrderIds: readonly string[],
): RackTile[] {
  if (localOrderIds.length === 0) {
    return [...serverRack];
  }
  const rank = new Map<string, number>();
  for (let i = 0; i < localOrderIds.length; i++) {
    rank.set(localOrderIds[i], i);
  }
  return [...serverRack].sort((a, b) => {
    const ra = rank.get(a.id) ?? 1000;
    const rb = rank.get(b.id) ?? 1000;
    return ra - rb;
  });
}
