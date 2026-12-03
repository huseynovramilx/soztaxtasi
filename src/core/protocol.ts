/**
 * Shared HTTP & WebSocket wire protocol for SözTaxtası Online Multiplayer ("Dostla Oyna").
 * Imported by both the browser PWA client and the Cloudflare Worker + Durable Object server.
 */

import { azUpper, sanitizeAzText } from './alphabet';
import type { GameAction } from './engine';
import type { PlayerScopedGameState } from './redaction';

export const PROTOCOL_VERSION = 1 as const;

/**
 * Unambiguous 30-character room code alphabet (excludes 0/O and 1/I/İ/L to prevent visual
 * confusion and Azerbaijani dotted/dotless-I keyboard ambiguity). 30^6 = 729,000,000 codes.
 */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;

const VALID_ROOM_CHARS = new Set<string>(ROOM_CODE_ALPHABET.split(''));

/** Normalize user-entered room codes using Azerbaijani-safe casing. */
export function normalizeRoomCode(raw: string): string {
  return azUpper(raw)
    .replace(/[\s-]+/g, '')
    .trim();
}

export function isValidRoomCode(code: string): boolean {
  if (code.length !== ROOM_CODE_LENGTH) return false;
  for (let i = 0; i < code.length; i++) {
    if (!VALID_ROOM_CHARS.has(code[i])) return false;
  }
  return true;
}

/** Generate a 6-character room code from cryptographically random bytes. */
export function generateRoomCode(randomBytes: Uint8Array): string {
  if (randomBytes.length < ROOM_CODE_LENGTH) {
    throw new Error('Otaq kodu yaratmaq üçün kifayət qədər təsadüfi bayt yoxdur.');
  }
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code += ROOM_CODE_ALPHABET[randomBytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

/** Sanitize an Azerbaijani player display name (max 20 chars, NFC + schwa lookalikes fixed). */
export function sanitizePlayerNameAz(raw: string | undefined, fallbackAz: string = 'Oyunçu'): string {
  if (!raw) return fallbackAz;
  const sanitizedChars = Array.from(sanitizeAzText(raw))
    .map((ch) => {
      const code = ch.charCodeAt(0);
      return code <= 0x1f || code === 0x7f ? ' ' : ch;
    })
    .join('');
  const cleaned = sanitizedChars.replace(/\s+/g, ' ').trim().slice(0, 20);
  return cleaned || fallbackAz;
}

export type RoomPhase = 'waiting' | 'playing' | 'finished';

export type OnlineErrorCode =
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'INVALID_CODE'
  | 'UNAUTHORIZED'
  | 'NOT_YOUR_TURN'
  | 'STALE_TURN'
  | 'INVALID_ACTION'
  | 'PROTOCOL_ERROR'
  | 'ROOM_EXPIRED';

export interface CreateRoomRequest {
  hostName: string;
}

export interface CreateRoomResponse {
  roomCode: string;
  playerToken: string;
  seatIndex: 0;
  playerId: 'p1';
  hostName: string;
}

export type ClientMessage =
  | {
      type: 'AUTH_JOIN';
      roomCode: string;
      playerName: string;
      playerToken?: string;
      protocolVersion: number;
    }
  | {
      type: 'SUBMIT_ACTION';
      clientActionId: string;
      expectedTurnNumber: number;
      action: GameAction;
    }
  | {
      type: 'REMATCH_REQUEST';
    }
  | {
      type: 'LEAVE_ROOM';
    }
  | {
      type: 'PING';
    };

export type ServerMessage =
  | {
      type: 'WELCOME';
      roomCode: string;
      seatIndex: 0 | 1;
      playerId: string;
      playerToken: string;
      roomPhase: RoomPhase;
      hostName: string;
      guestName: string | null;
    }
  | {
      type: 'LOBBY_STATE';
      roomCode: string;
      hostName: string;
      guestName: string | null;
      hostConnected: boolean;
    }
  | {
      type: 'STATE_SYNC';
      state: PlayerScopedGameState;
      connected: [boolean, boolean];
      lastSeenAt: [number, number];
      rematchVotes: [boolean, boolean];
    }
  | {
      type: 'PRESENCE_UPDATE';
      connected: [boolean, boolean];
      lastSeenAt: [number, number];
    }
  | {
      type: 'ACTION_ACK';
      clientActionId: string;
      turnNumber: number;
    }
  | {
      type: 'ACTION_REJECTED';
      clientActionId: string;
      errorAz: string;
      state: PlayerScopedGameState;
    }
  | {
      type: 'REMATCH_STATUS';
      votes: [boolean, boolean];
    }
  | {
      type: 'ROOM_CLOSED';
      reasonAz: string;
    }
  | {
      type: 'ERROR';
      code: OnlineErrorCode;
      messageAz: string;
      fatal: boolean;
    }
  | {
      type: 'PONG';
    };
