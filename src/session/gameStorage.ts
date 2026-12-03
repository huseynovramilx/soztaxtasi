/**
 * Persistent local game state, online session credentials, and isolated AI vs Online
 * player statistics via IndexedDB (idb-keyval).
 */

import { get, set, del } from 'idb-keyval';
import type { AiDifficulty, GameState } from '../core/engine';
import type { RoomPhase } from '../core/protocol';
import type { PlayerScopedGameState } from '../core/redaction';

const ACTIVE_GAME_KEY = 'soztaxtasi:v1:active-game';
const STATS_KEY = 'soztaxtasi:v1:player-stats';
const ONLINE_STATS_KEY = 'soztaxtasi:v1:online-stats';
const ONLINE_SESSION_KEY = 'soztaxtasi:v1:online-session';
const PREFS_KEY = 'soztaxtasi:v1:prefs';

export interface PlayerStats {
  gamesPlayed: number;
  wins: number;
  losses: number;
  draws: number;
  bestGameScore: number;
  highestTurnScore: number;
  bestWord: { word: string; score: number } | null;
  winsByDifficulty: Record<AiDifficulty, number>;
  currentStreak: number;
  bestStreak: number;
}

export interface OnlinePlayerStats {
  gamesPlayed: number;
  wins: number;
  losses: number;
  draws: number;
  bestGameScore: number;
  highestTurnScore: number;
  bestWord: { word: string; score: number } | null;
  currentStreak: number;
  bestStreak: number;
  recordedGameIds: string[];
}

export interface OnlineSessionRecord {
  roomCode: string;
  playerToken: string;
  seatIndex: 0 | 1;
  playerId: string;
  playerName: string;
  hostName: string;
  guestName: string | null;
  roomPhase: RoomPhase;
  lastScopedState: PlayerScopedGameState | null;
  rackOrderIds: string[];
  endgameDismissed?: boolean;
  updatedAt: number;
}

export interface UserPreferences {
  soundEnabled: boolean;
  defaultDifficulty: AiDifficulty;
  playerName?: string;
}

export const DEFAULT_STATS: PlayerStats = {
  gamesPlayed: 0,
  wins: 0,
  losses: 0,
  draws: 0,
  bestGameScore: 0,
  highestTurnScore: 0,
  bestWord: null,
  winsByDifficulty: {
    asan: 0,
    orta: 0,
    cetin: 0,
  },
  currentStreak: 0,
  bestStreak: 0,
};

export const DEFAULT_ONLINE_STATS: OnlinePlayerStats = {
  gamesPlayed: 0,
  wins: 0,
  losses: 0,
  draws: 0,
  bestGameScore: 0,
  highestTurnScore: 0,
  bestWord: null,
  currentStreak: 0,
  bestStreak: 0,
  recordedGameIds: [],
};

export const DEFAULT_PREFS: UserPreferences = {
  soundEnabled: true,
  defaultDifficulty: 'orta',
  playerName: '',
};

export async function loadActiveGame(): Promise<GameState | null> {
  try {
    const saved = await get<GameState>(ACTIVE_GAME_KEY);
    return saved ?? null;
  } catch {
    return null;
  }
}

export async function saveActiveGame(state: GameState): Promise<void> {
  try {
    await set(ACTIVE_GAME_KEY, state);
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export async function clearActiveGame(): Promise<void> {
  try {
    await del(ACTIVE_GAME_KEY);
  } catch {
    // Ignore
  }
}

export async function loadOnlineSession(): Promise<OnlineSessionRecord | null> {
  try {
    const saved = await get<OnlineSessionRecord>(ONLINE_SESSION_KEY);
    return saved ?? null;
  } catch {
    return null;
  }
}

export async function saveOnlineSession(record: OnlineSessionRecord): Promise<void> {
  try {
    await set(ONLINE_SESSION_KEY, record);
  } catch {
    // Ignore storage errors
  }
}

export async function clearOnlineSession(): Promise<void> {
  try {
    await del(ONLINE_SESSION_KEY);
  } catch {
    // Ignore
  }
}

export async function loadPlayerStats(): Promise<PlayerStats> {
  try {
    const saved = await get<PlayerStats>(STATS_KEY);
    return saved ? { ...DEFAULT_STATS, ...saved } : { ...DEFAULT_STATS };
  } catch {
    return { ...DEFAULT_STATS };
  }
}

export async function recordCompletedGame(state: GameState): Promise<PlayerStats> {
  const stats = await loadPlayerStats();
  if (state.status !== 'finished' || !state.endgame || state.mode !== 'vs_ai') {
    return stats;
  }

  const human = state.players[0];
  const opponent = state.players[1];

  stats.gamesPlayed += 1;
  if (human.score > stats.bestGameScore) {
    stats.bestGameScore = human.score;
  }

  for (const move of state.moveHistory) {
    if (move.playerId === human.id && move.type === 'play') {
      if (move.scoreDelta > stats.highestTurnScore) {
        stats.highestTurnScore = move.scoreDelta;
      }
      if (move.words) {
        for (const w of move.words) {
          if (!stats.bestWord || w.score > stats.bestWord.score) {
            stats.bestWord = { word: w.word, score: w.score };
          }
        }
      }
    }
  }

  if (state.endgame.winnerId === human.id) {
    stats.wins += 1;
    stats.currentStreak += 1;
    if (stats.currentStreak > stats.bestStreak) {
      stats.bestStreak = stats.currentStreak;
    }
    if (opponent.isAi && opponent.aiDifficulty) {
      stats.winsByDifficulty[opponent.aiDifficulty] =
        (stats.winsByDifficulty[opponent.aiDifficulty] ?? 0) + 1;
    }
  } else if (state.endgame.winnerId === null) {
    stats.draws += 1;
  } else {
    stats.losses += 1;
    stats.currentStreak = 0;
  }

  try {
    await set(STATS_KEY, stats);
  } catch {
    // Ignore
  }
  return stats;
}

export async function loadOnlineStats(): Promise<OnlinePlayerStats> {
  try {
    const saved = await get<OnlinePlayerStats>(ONLINE_STATS_KEY);
    return saved
      ? {
          ...DEFAULT_ONLINE_STATS,
          ...saved,
          recordedGameIds: Array.isArray(saved.recordedGameIds) ? saved.recordedGameIds : [],
        }
      : { ...DEFAULT_ONLINE_STATS, recordedGameIds: [] };
  } catch {
    return { ...DEFAULT_ONLINE_STATS, recordedGameIds: [] };
  }
}

export async function recordCompletedOnlineGame(
  state: PlayerScopedGameState,
): Promise<OnlinePlayerStats> {
  const stats = await loadOnlineStats();
  if (state.status !== 'finished' || !state.endgame || state.mode !== 'online') {
    return stats;
  }
  if (stats.recordedGameIds.includes(state.gameId)) {
    return stats;
  }

  const me = state.players[state.myPlayerIndex];

  stats.gamesPlayed += 1;
  if (me.score > stats.bestGameScore) {
    stats.bestGameScore = me.score;
  }

  for (const move of state.moveHistory) {
    if (move.playerId === me.id && move.type === 'play') {
      if (move.scoreDelta > stats.highestTurnScore) {
        stats.highestTurnScore = move.scoreDelta;
      }
      if (move.words) {
        for (const w of move.words) {
          if (!stats.bestWord || w.score > stats.bestWord.score) {
            stats.bestWord = { word: w.word, score: w.score };
          }
        }
      }
    }
  }

  if (state.endgame.winnerId === me.id) {
    stats.wins += 1;
    stats.currentStreak += 1;
    if (stats.currentStreak > stats.bestStreak) {
      stats.bestStreak = stats.currentStreak;
    }
  } else if (state.endgame.winnerId === null) {
    stats.draws += 1;
  } else {
    stats.losses += 1;
    stats.currentStreak = 0;
  }

  stats.recordedGameIds = [...stats.recordedGameIds, state.gameId].slice(-50);

  try {
    await set(ONLINE_STATS_KEY, stats);
  } catch {
    // Ignore
  }
  return stats;
}

export async function loadPreferences(): Promise<UserPreferences> {
  try {
    const saved = await get<UserPreferences>(PREFS_KEY);
    return saved ? { ...DEFAULT_PREFS, ...saved } : { ...DEFAULT_PREFS };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export async function savePreferences(prefs: UserPreferences): Promise<void> {
  try {
    await set(PREFS_KEY, prefs);
  } catch {
    // Ignore
  }
}
