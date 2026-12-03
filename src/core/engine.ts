/**
 * Pure, deterministic Scrabble game engine for SözTaxtası.
 * Designed with zero UI dependencies so the exact same reducer runs locally in MVP
 * (Single-Player vs AI / Pass-and-Play) and on a server in v2 Online Multiplayer.
 */

import {
  createRng,
  createShuffledBag,
  type AzLetter,
  type RackTile,
} from './alphabet';
import {
  analyzePlacements,
  cloneBoard,
  createEmptyBoard,
  formatCoord,
  RACK_SIZE,
  type BoardGrid,
  type DraftPlacement,
  type PlacementAnalysis,
  type ScoredWord,
} from './board';
import type { AzDictionary } from './dictionary';

export type AiDifficulty = 'asan' | 'orta' | 'cetin';
export type GameMode = 'vs_ai' | 'pass_and_play' | 'online';

export interface PlayerState {
  id: string;
  name: string;
  isAi: boolean;
  aiDifficulty?: AiDifficulty;
  rack: RackTile[];
  score: number;
}

export interface MoveHistoryEntry {
  turnNumber: number;
  playerId: string;
  playerName: string;
  type: 'play' | 'exchange' | 'pass' | 'resign';
  words?: { word: string; score: number; coord: string; direction: 'H' | 'V' }[];
  tilesPlacedCount?: number;
  bingoBonus?: number;
  scoreDelta: number;
  exchangedCount?: number;
  timestamp: number;
}

export interface EndgameAdjustment {
  playerId: string;
  playerName: string;
  remainingLetters: string[];
  scoreBeforeAdjustment: number;
  adjustment: number;
  finalScore: number;
}

export interface EndgameSummary {
  reason: 'rack_out' | 'scoreless_limit' | 'resign';
  winnerId: string | null; // null = draw
  adjustments: EndgameAdjustment[];
}

export interface GameState {
  gameId: string;
  mode: GameMode;
  board: BoardGrid;
  bag: RackTile[];
  players: [PlayerState, PlayerState];
  currentPlayerIndex: 0 | 1;
  turnNumber: number;
  consecutiveScorelessTurns: number;
  moveHistory: MoveHistoryEntry[];
  status: 'playing' | 'finished';
  endgame?: EndgameSummary;
  rngSeed: number;
  lastMoveCoords: { row: number; col: number }[];
  passCurtainOpen?: boolean;
  endgameDismissed?: boolean;
}

export interface CreateGameOptions {
  gameId?: string;
  mode?: GameMode;
  playerName?: string;
  secondPlayerName?: string;
  aiDifficulty?: AiDifficulty;
  seed?: number;
}

export interface WordValidityPreview extends ScoredWord {
  isValid: boolean;
}

export interface DraftPreviewResult {
  status: 'empty' | 'incomplete_geometry' | 'invalid_words' | 'valid';
  analysis: PlacementAnalysis;
  wordChecks: WordValidityPreview[];
  invalidWords: string[];
  totalScore: number;
  bingoBonus: number;
  anchorCell: { row: number; col: number } | null;
  messageAz: string;
}

export type GameAction =
  | {
      type: 'PLAY_TILES';
      placements: {
        tileId: string;
        row: number;
        col: number;
        assignedLetter?: AzLetter;
      }[];
    }
  | {
      type: 'EXCHANGE_TILES';
      tileIds: string[];
    }
  | {
      type: 'PASS_TURN';
    }
  | {
      type: 'RESIGN';
      playerId: string;
    };

export interface EngineActionResult {
  ok: boolean;
  state: GameState;
  errorAz?: string;
}

export const MAX_CONSECUTIVE_SCORELESS_TURNS = 6;

const AI_NAMES: Record<AiDifficulty, string> = {
  asan: 'Bota (Asan)',
  orta: 'Ustad (Orta)',
  cetin: 'Dahi (Çətin)',
};

function drawFromBag(bag: RackTile[], count: number): { drawn: RackTile[]; nextBag: RackTile[] } {
  const actual = Math.min(count, bag.length);
  return {
    drawn: bag.slice(0, actual),
    nextBag: bag.slice(actual),
  };
}

export function reorderPlayerRack(
  state: GameState,
  playerIndex: 0 | 1,
  orderedIds: readonly string[],
): GameState {
  const player = state.players[playerIndex];
  const rank = new Map(orderedIds.map((id, i) => [id, i]));
  const sortedRack = [...player.rack].sort(
    (a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999),
  );
  const nextPlayers: [PlayerState, PlayerState] = [
    { ...state.players[0] },
    { ...state.players[1] },
  ];
  nextPlayers[playerIndex] = { ...player, rack: sortedRack };
  return {
    ...state,
    players: nextPlayers,
  };
}

export function createInitialGame(options: CreateGameOptions = {}): GameState {
  const seed = options.seed ?? Date.now();
  const mode = options.mode ?? 'vs_ai';
  const aiDifficulty = options.aiDifficulty ?? 'orta';
  const initialBag = createShuffledBag(seed);

  const p0Draw = drawFromBag(initialBag, RACK_SIZE);
  const p1Draw = drawFromBag(p0Draw.nextBag, RACK_SIZE);

  // Decide starting player deterministically from seed
  const rng = createRng(seed ^ 0x9e3779b9);
  const starter: 0 | 1 = mode === 'vs_ai' ? 0 : rng() < 0.5 ? 0 : 1;
  const defaultP0Name = mode === 'vs_ai' ? 'Siz' : 'Oyunçu 1';

  const p0: PlayerState = {
    id: 'p1',
    name: options.playerName?.trim() || defaultP0Name,
    isAi: false,
    rack: p0Draw.drawn,
    score: 0,
  };

  const p1: PlayerState =
    mode === 'vs_ai'
      ? {
          id: 'ai',
          name: AI_NAMES[aiDifficulty],
          isAi: true,
          aiDifficulty,
          rack: p1Draw.drawn,
          score: 0,
        }
      : {
          id: 'p2',
          name: options.secondPlayerName?.trim() || 'Oyunçu 2',
          isAi: false,
          rack: p1Draw.drawn,
          score: 0,
        };

  return {
    gameId: options.gameId ?? `game-${seed}`,
    mode,
    board: createEmptyBoard(),
    bag: p1Draw.nextBag,
    players: [p0, p1],
    currentPlayerIndex: starter,
    turnNumber: 1,
    consecutiveScorelessTurns: 0,
    moveHistory: [],
    status: 'playing',
    rngSeed: (seed + 104729) >>> 0,
    lastMoveCoords: [],
    passCurtainOpen: mode === 'pass_and_play',
    endgameDismissed: false,
  };
}

/**
 * Evaluate draft placements BEFORE pressing "Oyna" for instant visual feedback & live score pill.
 */
export function previewDraftMove(
  state: Pick<GameState, 'board'>,
  drafts: readonly DraftPlacement[],
  dict: AzDictionary,
): DraftPreviewResult {
  const analysis = analyzePlacements(state.board, drafts);
  if (drafts.length === 0) {
    return {
      status: 'empty',
      analysis,
      wordChecks: [],
      invalidWords: [],
      totalScore: 0,
      bingoBonus: 0,
      anchorCell: null,
      messageAz: '',
    };
  }

  const sortedDrafts = [...drafts].sort((a, b) =>
    a.row !== b.row ? a.row - b.row : a.col - b.col,
  );
  const anchorCell = {
    row: sortedDrafts[sortedDrafts.length - 1].row,
    col: sortedDrafts[sortedDrafts.length - 1].col,
  };

  if (!analysis.validGeometry) {
    return {
      status: 'incomplete_geometry',
      analysis,
      wordChecks: [],
      invalidWords: [],
      totalScore: 0,
      bingoBonus: 0,
      anchorCell,
      messageAz: analysis.errorMessageAz ?? 'Yerləşdirmə qaydaya uyğun deyil.',
    };
  }

  const wordChecks: WordValidityPreview[] = analysis.words.map((w) => ({
    ...w,
    isValid: dict.isValidWord(w.word),
  }));

  const invalidWords = wordChecks.filter((w) => !w.isValid).map((w) => w.word);

  if (invalidWords.length > 0) {
    return {
      status: 'invalid_words',
      analysis,
      wordChecks,
      invalidWords,
      totalScore: analysis.totalScore,
      bingoBonus: analysis.bingoBonus,
      anchorCell,
      messageAz: `Lüğətdə yoxdur: ${invalidWords.join(', ')}`,
    };
  }

  const wordsLabel = wordChecks.map((w) => `${w.word} (+${w.score})`).join(' · ');
  const bingoNote = analysis.bingoBonus > 0 ? ` · Bütöv əl +${analysis.bingoBonus}!` : '';

  return {
    status: 'valid',
    analysis,
    wordChecks,
    invalidWords: [],
    totalScore: analysis.totalScore,
    bingoBonus: analysis.bingoBonus,
    anchorCell,
    messageAz: `${wordsLabel}${bingoNote}`,
  };
}

function settleEndgame(
  players: [PlayerState, PlayerState],
  reason: 'rack_out' | 'scoreless_limit',
  finisherIndex?: 0 | 1,
): { updatedPlayers: [PlayerState, PlayerState]; summary: EndgameSummary } {
  const rackSums = players.map((p) =>
    p.rack.reduce((acc, t) => acc + (t.isBlank ? 0 : t.points), 0),
  ) as [number, number];

  const adjustments: EndgameAdjustment[] = [];
  const nextPlayers: [PlayerState, PlayerState] = [
    { ...players[0], rack: [...players[0].rack] },
    { ...players[1], rack: [...players[1].rack] },
  ];

  if (reason === 'rack_out' && finisherIndex !== undefined) {
    const otherIdx: 0 | 1 = finisherIndex === 0 ? 1 : 0;
    const bonusFromOpponent = rackSums[otherIdx];

    for (const idx of [0, 1] as const) {
      const p = nextPlayers[idx];
      const before = p.score;
      const delta = idx === finisherIndex ? bonusFromOpponent : -rackSums[idx];
      p.score = before + delta;
      adjustments.push({
        playerId: p.id,
        playerName: p.name,
        remainingLetters: p.rack.map((t) => t.letter),
        scoreBeforeAdjustment: before,
        adjustment: delta,
        finalScore: p.score,
      });
    }
  } else {
    for (const idx of [0, 1] as const) {
      const p = nextPlayers[idx];
      const before = p.score;
      const delta = -rackSums[idx];
      p.score = before + delta;
      adjustments.push({
        playerId: p.id,
        playerName: p.name,
        remainingLetters: p.rack.map((t) => t.letter),
        scoreBeforeAdjustment: before,
        adjustment: delta,
        finalScore: p.score,
      });
    }
  }

  let winnerId: string | null = null;
  if (nextPlayers[0].score > nextPlayers[1].score) {
    winnerId = nextPlayers[0].id;
  } else if (nextPlayers[1].score > nextPlayers[0].score) {
    winnerId = nextPlayers[1].id;
  } else if (adjustments[0].scoreBeforeAdjustment !== adjustments[1].scoreBeforeAdjustment) {
    winnerId =
      adjustments[0].scoreBeforeAdjustment > adjustments[1].scoreBeforeAdjustment
        ? nextPlayers[0].id
        : nextPlayers[1].id;
  }

  return {
    updatedPlayers: nextPlayers,
    summary: {
      reason,
      winnerId,
      adjustments,
    },
  };
}

/**
 * Pure state transition function for all game actions.
 */
export function applyAction(
  state: GameState,
  action: GameAction,
  dict: AzDictionary,
  now: number = Date.now(),
): EngineActionResult {
  if (state.status !== 'playing') {
    return { ok: false, state, errorAz: 'Oyun artıq başa çatıb.' };
  }

  const pIdx = state.currentPlayerIndex;
  const activePlayer = state.players[pIdx];
  const nextPlayerIdx: 0 | 1 = pIdx === 0 ? 1 : 0;

  if (action.type === 'RESIGN') {
    const resignIdx = state.players[0].id === action.playerId ? 0 : 1;
    const winnerIdx: 0 | 1 = resignIdx === 0 ? 1 : 0;
    const entry: MoveHistoryEntry = {
      turnNumber: state.turnNumber,
      playerId: state.players[resignIdx].id,
      playerName: state.players[resignIdx].name,
      type: 'resign',
      scoreDelta: 0,
      timestamp: now,
    };
    return {
      ok: true,
      state: {
        ...state,
        status: 'finished',
        moveHistory: [...state.moveHistory, entry],
        endgame: {
          reason: 'resign',
          winnerId: state.players[winnerIdx].id,
          adjustments: state.players.map((p) => ({
            playerId: p.id,
            playerName: p.name,
            remainingLetters: p.rack.map((t) => t.letter),
            scoreBeforeAdjustment: p.score,
            adjustment: 0,
            finalScore: p.score,
          })),
        },
      },
    };
  }

  if (action.type === 'PASS_TURN') {
    const nextScoreless = state.consecutiveScorelessTurns + 1;
    const entry: MoveHistoryEntry = {
      turnNumber: state.turnNumber,
      playerId: activePlayer.id,
      playerName: activePlayer.name,
      type: 'pass',
      scoreDelta: 0,
      timestamp: now,
    };

    if (nextScoreless >= MAX_CONSECUTIVE_SCORELESS_TURNS) {
      const { updatedPlayers, summary } = settleEndgame(state.players, 'scoreless_limit');
      return {
        ok: true,
        state: {
          ...state,
          players: updatedPlayers,
          consecutiveScorelessTurns: nextScoreless,
          moveHistory: [...state.moveHistory, entry],
          status: 'finished',
          endgame: summary,
          lastMoveCoords: [],
          passCurtainOpen: false,
        },
      };
    }

    return {
      ok: true,
      state: {
        ...state,
        currentPlayerIndex: nextPlayerIdx,
        turnNumber: state.turnNumber + 1,
        consecutiveScorelessTurns: nextScoreless,
        moveHistory: [...state.moveHistory, entry],
        lastMoveCoords: [],
        passCurtainOpen: state.mode === 'pass_and_play',
      },
    };
  }

  if (action.type === 'EXCHANGE_TILES') {
    if (action.tileIds.length === 0) {
      return { ok: false, state, errorAz: 'Dəyişmək üçün ən azı bir hərf seçin.' };
    }
    if (state.bag.length < RACK_SIZE) {
      return {
        ok: false,
        state,
        errorAz: `Torbada ən azı ${RACK_SIZE} hərf olduqda dəyişmək mümkündür.`,
      };
    }

    const toSwapSet = new Set(action.tileIds);
    const keptRack: RackTile[] = [];
    const returnedTiles: RackTile[] = [];
    for (const tile of activePlayer.rack) {
      if (toSwapSet.has(tile.id)) {
        returnedTiles.push(tile);
        toSwapSet.delete(tile.id);
      } else {
        keptRack.push(tile);
      }
    }
    if (toSwapSet.size > 0 || returnedTiles.length !== action.tileIds.length) {
      return { ok: false, state, errorAz: 'Seçilmiş hərflər rəfdə tapılmadı.' };
    }

    const { drawn, nextBag } = drawFromBag(state.bag, returnedTiles.length);
    const mergedBag = [...nextBag, ...returnedTiles];
    const rng = createRng(state.rngSeed);
    for (let i = mergedBag.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = mergedBag[i];
      mergedBag[i] = mergedBag[j];
      mergedBag[j] = tmp;
    }

    const updatedPlayers: [PlayerState, PlayerState] = [
      { ...state.players[0] },
      { ...state.players[1] },
    ];
    updatedPlayers[pIdx] = {
      ...activePlayer,
      rack: [...keptRack, ...drawn],
    };

    const nextScoreless = state.consecutiveScorelessTurns + 1;
    const entry: MoveHistoryEntry = {
      turnNumber: state.turnNumber,
      playerId: activePlayer.id,
      playerName: activePlayer.name,
      type: 'exchange',
      exchangedCount: returnedTiles.length,
      scoreDelta: 0,
      timestamp: now,
    };

    if (nextScoreless >= MAX_CONSECUTIVE_SCORELESS_TURNS) {
      const settled = settleEndgame(updatedPlayers, 'scoreless_limit');
      return {
        ok: true,
        state: {
          ...state,
          bag: mergedBag,
          players: settled.updatedPlayers,
          consecutiveScorelessTurns: nextScoreless,
          moveHistory: [...state.moveHistory, entry],
          status: 'finished',
          endgame: settled.summary,
          rngSeed: (state.rngSeed + 31337) >>> 0,
          lastMoveCoords: [],
          passCurtainOpen: false,
        },
      };
    }

    return {
      ok: true,
      state: {
        ...state,
        bag: mergedBag,
        players: updatedPlayers,
        currentPlayerIndex: nextPlayerIdx,
        turnNumber: state.turnNumber + 1,
        consecutiveScorelessTurns: nextScoreless,
        moveHistory: [...state.moveHistory, entry],
        rngSeed: (state.rngSeed + 31337) >>> 0,
        lastMoveCoords: [],
        passCurtainOpen: state.mode === 'pass_and_play',
      },
    };
  }

  // PLAY_TILES
  const rackById = new Map(activePlayer.rack.map((t) => [t.id, t]));
  const usedIds = new Set<string>();
  const drafts: DraftPlacement[] = [];

  for (const pl of action.placements) {
    if (usedIds.has(pl.tileId)) {
      return { ok: false, state, errorAz: 'Eyni hərf daşı iki dəfə istifadə oluna bilməz.' };
    }
    const rackTile = rackById.get(pl.tileId);
    if (!rackTile) {
      return { ok: false, state, errorAz: 'Hərf daşı oyunçunun rəfində deyil.' };
    }
    usedIds.add(pl.tileId);
    const assignedLetter: AzLetter | undefined = rackTile.isBlank
      ? pl.assignedLetter
      : (rackTile.letter as AzLetter);
    if (!assignedLetter) {
      return { ok: false, state, errorAz: 'Joker (★) daşı üçün hərf seçilməlidir.' };
    }
    drafts.push({
      row: pl.row,
      col: pl.col,
      tile: rackTile,
      assignedLetter,
    });
  }

  const preview = previewDraftMove(state, drafts, dict);
  if (preview.status !== 'valid') {
    return {
      ok: false,
      state,
      errorAz: preview.messageAz || 'Gediş etibarsızdır.',
    };
  }

  const nextBoard = cloneBoard(state.board);
  const placedCoords: { row: number; col: number }[] = [];
  for (const d of drafts) {
    nextBoard[d.row][d.col] = {
      id: d.tile.id,
      letter: d.assignedLetter,
      points: d.tile.isBlank ? 0 : d.tile.points,
      isBlank: d.tile.isBlank,
      turnPlaced: state.turnNumber,
    };
    placedCoords.push({ row: d.row, col: d.col });
  }

  const remainingRack = activePlayer.rack.filter((t) => !usedIds.has(t.id));
  const { drawn, nextBag } = drawFromBag(state.bag, drafts.length);
  const refilledRack = [...remainingRack, ...drawn];

  const updatedPlayers: [PlayerState, PlayerState] = [
    { ...state.players[0] },
    { ...state.players[1] },
  ];
  updatedPlayers[pIdx] = {
    ...activePlayer,
    rack: refilledRack,
    score: activePlayer.score + preview.totalScore,
  };

  const entry: MoveHistoryEntry = {
    turnNumber: state.turnNumber,
    playerId: activePlayer.id,
    playerName: activePlayer.name,
    type: 'play',
    words: preview.wordChecks.map((w) => ({
      word: w.word,
      score: w.score,
      coord: formatCoord(w.cells[0].row, w.cells[0].col),
      direction: w.direction,
    })),
    tilesPlacedCount: drafts.length,
    bingoBonus: preview.bingoBonus,
    scoreDelta: preview.totalScore,
    timestamp: now,
  };

  // Check rack-out termination (bag is empty AND active player used all remaining tiles)
  if (nextBag.length === 0 && refilledRack.length === 0) {
    const settled = settleEndgame(updatedPlayers, 'rack_out', pIdx);
    return {
      ok: true,
      state: {
        ...state,
        board: nextBoard,
        bag: nextBag,
        players: settled.updatedPlayers,
        consecutiveScorelessTurns: 0,
        moveHistory: [...state.moveHistory, entry],
        status: 'finished',
        endgame: settled.summary,
        lastMoveCoords: placedCoords,
        passCurtainOpen: false,
      },
    };
  }

  return {
    ok: true,
    state: {
      ...state,
      board: nextBoard,
      bag: nextBag,
      players: updatedPlayers,
      currentPlayerIndex: nextPlayerIdx,
      turnNumber: state.turnNumber + 1,
      consecutiveScorelessTurns: 0,
      moveHistory: [...state.moveHistory, entry],
      lastMoveCoords: placedCoords,
      passCurtainOpen: state.mode === 'pass_and_play',
    },
  };
}
