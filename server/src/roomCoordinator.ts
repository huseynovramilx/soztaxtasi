/**
 * Pure, deterministic server-side room state coordinator for SözTaxtası Online Multiplayer.
 *
 * Encapsulates seat token hashing (SHA-256), CSPRNG seeding, seat authentication/reconnection,
 * authoritative `applyAction` execution, per-seat `PlayerScopedGameState` redaction, rematch
 * voting, and abandoned-room TTL calculation so it can be both unit-tested directly in Vitest
 * and driven by `GameRoomDO` on Cloudflare Workers.
 */

import type { AzDictionary } from '../../src/core/dictionary';
import {
  applyAction,
  createInitialGame,
  type GameAction,
  type GameState,
} from '../../src/core/engine';
import {
  PROTOCOL_VERSION,
  sanitizePlayerNameAz,
  type ClientMessage,
  type CreateRoomResponse,
  type RoomPhase,
  type ServerMessage,
} from '../../src/core/protocol';
import { redactGameStateForSeat } from '../../src/core/redaction';

export const LOBBY_TTL_MS = 30 * 60 * 1000; // 30 minutes waiting for friend
export const INACTIVE_GAME_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours idle in untimed game
export const FINISHED_TTL_MS = 60 * 60 * 1000; // 1 hour post-game rematch/review window

export interface SeatRecord {
  playerId: 'p1' | 'p2';
  name: string;
  tokenHash: string;
  connected: boolean;
  lastSeenAt: number;
  lastActionId: string | null;
}

export interface RoomRecord {
  roomCode: string;
  phase: RoomPhase;
  createdAt: number;
  updatedAt: number;
  matchSeq: number;
  lastStarterIndex: 0 | 1 | null;
  seats: [SeatRecord, SeatRecord | null];
  gameState: GameState | null;
  rematchVotes: [boolean, boolean];
}

export interface OutboundPacket {
  target: 'caller' | 'seat0' | 'seat1' | 'both';
  message: ServerMessage;
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i++) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function generateCsprngSeed(): number {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  // Ensure non-zero 32-bit unsigned seed
  return (arr[0] || 0x9e3779b9) >>> 0;
}

export function computeNextAlarmTimestamp(room: RoomRecord): number {
  if (room.phase === 'waiting') {
    return room.updatedAt + LOBBY_TTL_MS;
  }
  if (room.phase === 'finished') {
    return room.updatedAt + FINISHED_TTL_MS;
  }
  return room.updatedAt + INACTIVE_GAME_TTL_MS;
}

export function isRoomExpired(room: RoomRecord, now: number): boolean {
  return now >= computeNextAlarmTimestamp(room);
}

function getPresenceTuple(room: RoomRecord): {
  connected: [boolean, boolean];
  lastSeenAt: [number, number];
} {
  return {
    connected: [room.seats[0].connected, room.seats[1]?.connected ?? false],
    lastSeenAt: [room.seats[0].lastSeenAt, room.seats[1]?.lastSeenAt ?? 0],
  };
}

function buildStateSyncForSeat(room: RoomRecord, seatIndex: 0 | 1): ServerMessage {
  if (!room.gameState) {
    throw new Error('Oyun vəziyyəti hələ yaradılmayıb.');
  }
  const presence = getPresenceTuple(room);
  return {
    type: 'STATE_SYNC',
    state: redactGameStateForSeat(room.gameState, seatIndex, room.roomCode),
    connected: presence.connected,
    lastSeenAt: presence.lastSeenAt,
    rematchVotes: [...room.rematchVotes] as [boolean, boolean],
  };
}

export async function createRoomRecord(
  roomCode: string,
  rawHostName: string,
  now: number = Date.now(),
): Promise<{ room: RoomRecord; response: CreateRoomResponse }> {
  const hostName = sanitizePlayerNameAz(rawHostName, 'Ev sahibi');
  const playerToken = crypto.randomUUID();
  const tokenHash = await sha256Hex(playerToken);

  const room: RoomRecord = {
    roomCode,
    phase: 'waiting',
    createdAt: now,
    updatedAt: now,
    matchSeq: 1,
    lastStarterIndex: null,
    seats: [
      {
        playerId: 'p1',
        name: hostName,
        tokenHash,
        connected: false,
        lastSeenAt: now,
        lastActionId: null,
      },
      null,
    ],
    gameState: null,
    rematchVotes: [false, false],
  };

  return {
    room,
    response: {
      roomCode,
      playerToken,
      seatIndex: 0,
      playerId: 'p1',
      hostName,
    },
  };
}

export interface AuthJoinOutcome {
  ok: boolean;
  assignedSeat: 0 | 1 | null;
  packets: OutboundPacket[];
  closeCallerWith?: { code: number; reason: string };
}

export async function processAuthJoin(
  room: RoomRecord,
  msg: Extract<ClientMessage, { type: 'AUTH_JOIN' }>,
  now: number = Date.now(),
  seedOverride?: number,
): Promise<AuthJoinOutcome> {
  if (msg.protocolVersion !== PROTOCOL_VERSION) {
    return {
      ok: false,
      assignedSeat: null,
      packets: [
        {
          target: 'caller',
          message: {
            type: 'ERROR',
            code: 'PROTOCOL_ERROR',
            messageAz: 'Tətbiqin yeni versiyası mövcuddur. Zəhmət olmasa səhifəni yeniləyin.',
            fatal: true,
          },
        },
      ],
      closeCallerWith: { code: 4002, reason: 'PROTOCOL_MISMATCH' },
    };
  }

  // 1. Check token-authenticated seat reconnection (Seat 0 or Seat 1)
  if (msg.playerToken) {
    const candidateHash = await sha256Hex(msg.playerToken);
    for (const idx of [0, 1] as const) {
      const seat = room.seats[idx];
      if (seat && seat.tokenHash === candidateHash) {
        seat.connected = true;
        seat.lastSeenAt = now;
        room.updatedAt = now;

        const packets: OutboundPacket[] = [
          {
            target: 'caller',
            message: {
              type: 'WELCOME',
              roomCode: room.roomCode,
              seatIndex: idx,
              playerId: seat.playerId,
              playerToken: msg.playerToken,
              roomPhase: room.phase,
              hostName: room.seats[0].name,
              guestName: room.seats[1]?.name ?? null,
            },
          },
        ];

        if (room.phase === 'waiting') {
          packets.push({
            target: 'caller',
            message: {
              type: 'LOBBY_STATE',
              roomCode: room.roomCode,
              hostName: room.seats[0].name,
              guestName: null,
              hostConnected: room.seats[0].connected,
            },
          });
        } else {
          packets.push({
            target: 'caller',
            message: buildStateSyncForSeat(room, idx),
          });
          const otherTarget = idx === 0 ? 'seat1' : 'seat0';
          const presence = getPresenceTuple(room);
          packets.push({
            target: otherTarget,
            message: {
              type: 'PRESENCE_UPDATE',
              connected: presence.connected,
              lastSeenAt: presence.lastSeenAt,
            },
          });
        }

        return { ok: true, assignedSeat: idx, packets };
      }
    }
  }

  // 2. If room is waiting for a second player, admit caller into Seat 1 and start game!
  if (room.phase === 'waiting' && room.seats[1] === null) {
    let guestName = sanitizePlayerNameAz(msg.playerName, 'Qonaq');
    if (guestName === room.seats[0].name) {
      guestName = `${guestName} (2)`.slice(0, 20);
    }
    const guestToken = crypto.randomUUID();
    const guestHash = await sha256Hex(guestToken);

    room.seats[1] = {
      playerId: 'p2',
      name: guestName,
      tokenHash: guestHash,
      connected: true,
      lastSeenAt: now,
      lastActionId: null,
    };

    const seed = seedOverride ?? generateCsprngSeed();
    const game = createInitialGame({
      gameId: `online-${room.roomCode}-${room.matchSeq}`,
      mode: 'online',
      playerName: room.seats[0].name,
      secondPlayerName: guestName,
      seed,
    });

    room.gameState = game;
    room.lastStarterIndex = game.currentPlayerIndex;
    room.phase = 'playing';
    room.rematchVotes = [false, false];
    room.updatedAt = now;

    return {
      ok: true,
      assignedSeat: 1,
      packets: [
        {
          target: 'caller',
          message: {
            type: 'WELCOME',
            roomCode: room.roomCode,
            seatIndex: 1,
            playerId: 'p2',
            playerToken: guestToken,
            roomPhase: 'playing',
            hostName: room.seats[0].name,
            guestName,
          },
        },
        {
          target: 'seat1',
          message: buildStateSyncForSeat(room, 1),
        },
        {
          target: 'seat0',
          message: buildStateSyncForSeat(room, 0),
        },
      ],
    };
  }

  // 3. Room is already full / active and caller token did not match either seat
  return {
    ok: false,
    assignedSeat: null,
    packets: [
      {
        target: 'caller',
        message: {
          type: 'ERROR',
          code: 'ROOM_FULL',
          messageAz: 'Bu otaq artıq doludur və ya oyun davam edir.',
          fatal: true,
        },
      },
    ],
    closeCallerWith: { code: 4003, reason: 'ROOM_FULL' },
  };
}

export function processSubmitAction(
  room: RoomRecord,
  seatIndex: 0 | 1,
  msg: Extract<ClientMessage, { type: 'SUBMIT_ACTION' }>,
  dict: AzDictionary,
  now: number = Date.now(),
): { mutated: boolean; packets: OutboundPacket[] } {
  const seat = room.seats[seatIndex];
  if (!seat || !room.gameState) {
    return {
      mutated: false,
      packets: [
        {
          target: 'caller',
          message: {
            type: 'ERROR',
            code: 'INVALID_ACTION',
            messageAz: 'Oyun hələ başlamayıb.',
            fatal: false,
          },
        },
      ],
    };
  }

  // Idempotent retry protection for flaky mobile connections
  if (seat.lastActionId === msg.clientActionId) {
    return {
      mutated: false,
      packets: [
        {
          target: 'caller',
          message: {
            type: 'ACTION_ACK',
            clientActionId: msg.clientActionId,
            turnNumber: room.gameState.turnNumber,
          },
        },
        {
          target: 'caller',
          message: buildStateSyncForSeat(room, seatIndex),
        },
      ],
    };
  }

  if (room.phase !== 'playing' || room.gameState.status !== 'playing') {
    return {
      mutated: false,
      packets: [
        {
          target: 'caller',
          message: {
            type: 'ACTION_REJECTED',
            clientActionId: msg.clientActionId,
            errorAz: 'Oyun artıq başa çatıb.',
            state: redactGameStateForSeat(room.gameState, seatIndex, room.roomCode),
          },
        },
      ],
    };
  }

  let effectiveAction: GameAction = msg.action;

  if (msg.action.type === 'RESIGN') {
    // Enforce server-authoritative playerId so a seat can never resign on behalf of opponent
    effectiveAction = {
      type: 'RESIGN',
      playerId: seat.playerId,
    };
  } else {
    if (room.gameState.currentPlayerIndex !== seatIndex) {
      return {
        mutated: false,
        packets: [
          {
            target: 'caller',
            message: {
              type: 'ACTION_REJECTED',
              clientActionId: msg.clientActionId,
              errorAz: 'Hazırda rəqibin növbəsidir.',
              state: redactGameStateForSeat(room.gameState, seatIndex, room.roomCode),
            },
          },
        ],
      };
    }

    if (msg.expectedTurnNumber !== room.gameState.turnNumber) {
      return {
        mutated: false,
        packets: [
          {
            target: 'caller',
            message: {
              type: 'ACTION_REJECTED',
              clientActionId: msg.clientActionId,
              errorAz: 'Oyun vəziyyəti yenilənib, yenidən cəhd edin.',
              state: redactGameStateForSeat(room.gameState, seatIndex, room.roomCode),
            },
          },
        ],
      };
    }
  }

  const res = applyAction(room.gameState, effectiveAction, dict, now);
  if (!res.ok) {
    return {
      mutated: false,
      packets: [
        {
          target: 'caller',
          message: {
            type: 'ACTION_REJECTED',
            clientActionId: msg.clientActionId,
            errorAz: res.errorAz ?? 'Gediş qaydaya uyğun deyil.',
            state: redactGameStateForSeat(room.gameState, seatIndex, room.roomCode),
          },
        },
      ],
    };
  }

  room.gameState = res.state;
  seat.lastActionId = msg.clientActionId;
  seat.lastSeenAt = now;
  room.updatedAt = now;

  if (res.state.status === 'finished') {
    room.phase = 'finished';
    room.rematchVotes = [false, false];
  }

  return {
    mutated: true,
    packets: [
      {
        target: 'caller',
        message: {
          type: 'ACTION_ACK',
          clientActionId: msg.clientActionId,
          turnNumber: res.state.turnNumber,
        },
      },
      {
        target: 'seat0',
        message: buildStateSyncForSeat(room, 0),
      },
      {
        target: 'seat1',
        message: buildStateSyncForSeat(room, 1),
      },
    ],
  };
}

export function processRematchRequest(
  room: RoomRecord,
  seatIndex: 0 | 1,
  now: number = Date.now(),
  seedOverride?: number,
): { mutated: boolean; packets: OutboundPacket[] } {
  if (room.phase !== 'finished' || !room.seats[1]) {
    return {
      mutated: false,
      packets: [
        {
          target: 'caller',
          message: {
            type: 'ERROR',
            code: 'INVALID_ACTION',
            messageAz: 'Yeni oyun təklifi yalnız bitmiş oyundan sonra göndərilə bilər.',
            fatal: false,
          },
        },
      ],
    };
  }

  room.rematchVotes[seatIndex] = true;
  room.seats[seatIndex]!.lastSeenAt = now;
  room.updatedAt = now;

  if (room.rematchVotes[0] && room.rematchVotes[1]) {
    room.matchSeq += 1;
    const seed = seedOverride ?? generateCsprngSeed();
    const freshGame = createInitialGame({
      gameId: `online-${room.roomCode}-${room.matchSeq}`,
      mode: 'online',
      playerName: room.seats[0].name,
      secondPlayerName: room.seats[1].name,
      seed,
    });

    // Alternate starting seat across rematches for fairness
    if (room.lastStarterIndex !== null) {
      const nextStarter: 0 | 1 = room.lastStarterIndex === 0 ? 1 : 0;
      freshGame.currentPlayerIndex = nextStarter;
      room.lastStarterIndex = nextStarter;
    } else {
      room.lastStarterIndex = freshGame.currentPlayerIndex;
    }

    room.gameState = freshGame;
    room.phase = 'playing';
    room.rematchVotes = [false, false];
    room.seats[0].lastActionId = null;
    room.seats[1].lastActionId = null;

    return {
      mutated: true,
      packets: [
        { target: 'seat0', message: buildStateSyncForSeat(room, 0) },
        { target: 'seat1', message: buildStateSyncForSeat(room, 1) },
      ],
    };
  }

  return {
    mutated: true,
    packets: [
      {
        target: 'both',
        message: {
          type: 'REMATCH_STATUS',
          votes: [...room.rematchVotes] as [boolean, boolean],
        },
      },
    ],
  };
}

export function processLeaveRoom(
  room: RoomRecord,
  seatIndex: 0 | 1,
  now: number = Date.now(),
): { deleteRoom: boolean; mutated: boolean; packets: OutboundPacket[] } {
  if (room.phase === 'waiting' && seatIndex === 0) {
    return {
      deleteRoom: true,
      mutated: true,
      packets: [
        {
          target: 'both',
          message: {
            type: 'ROOM_CLOSED',
            reasonAz: 'Otaq sahibi gözləmə otağını ləğv etdi.',
          },
        },
      ],
    };
  }

  const seat = room.seats[seatIndex];
  if (seat) {
    seat.connected = false;
    seat.lastSeenAt = now;
  }
  room.rematchVotes = [false, false];
  room.updatedAt = now;

  const presence = getPresenceTuple(room);
  const packets: OutboundPacket[] = [
    {
      target: seatIndex === 0 ? 'seat1' : 'seat0',
      message: {
        type: 'PRESENCE_UPDATE',
        connected: presence.connected,
        lastSeenAt: presence.lastSeenAt,
      },
    },
  ];
  if (room.phase === 'finished') {
    packets.push({
      target: seatIndex === 0 ? 'seat1' : 'seat0',
      message: {
        type: 'REMATCH_STATUS',
        votes: [false, false],
      },
    });
  }

  return { deleteRoom: false, mutated: true, packets };
}

export function processSeatDisconnect(
  room: RoomRecord,
  seatIndex: 0 | 1,
  stillHasOtherSocketForSeat: boolean,
  now: number = Date.now(),
): { mutated: boolean; packets: OutboundPacket[] } {
  const seat = room.seats[seatIndex];
  if (!seat || stillHasOtherSocketForSeat) {
    return { mutated: false, packets: [] };
  }
  if (!seat.connected) {
    return { mutated: false, packets: [] };
  }

  seat.connected = false;
  seat.lastSeenAt = now;

  const presence = getPresenceTuple(room);
  return {
    mutated: true,
    packets: [
      {
        target: seatIndex === 0 ? 'seat1' : 'seat0',
        message: {
          type: 'PRESENCE_UPDATE',
          connected: presence.connected,
          lastSeenAt: presence.lastSeenAt,
        },
      },
    ],
  };
}
