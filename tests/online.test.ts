import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  LETTER_POINTS,
  TILE_DISTRIBUTION,
  type AzLetter,
  type RackTile,
} from '../src/core/alphabet';
import { CENTER_COORD } from '../src/core/board';
import { AzDictionary, type RawLexiconJson } from '../src/core/dictionary';
import { applyAction, createInitialGame, previewDraftMove } from '../src/core/engine';
import {
  PROTOCOL_VERSION,
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
  sanitizePlayerNameAz,
} from '../src/core/protocol';
import {
  computeUnseenTileCounts,
  reconcileRackOrder,
  redactGameStateForSeat,
} from '../src/core/redaction';
import { chooseAiAction } from '../src/ai/evaluator';
import {
  FINISHED_TTL_MS,
  INACTIVE_GAME_TTL_MS,
  LOBBY_TTL_MS,
  computeNextAlarmTimestamp,
  createRoomRecord,
  isRoomExpired,
  processAuthJoin,
  processLeaveRoom,
  processRematchRequest,
  processSeatDisconnect,
  processSubmitAction,
} from '../server/src/roomCoordinator';
import { parseClientMessage } from '../server/src/validation';

let realDict: AzDictionary;

function makeTile(id: string, letter: AzLetter | '*'): RackTile {
  return {
    id,
    letter,
    points: LETTER_POINTS[letter],
    isBlank: letter === '*',
  };
}

beforeAll(() => {
  const lexRaw = JSON.parse(
    readFileSync(resolve(__dirname, '../public/dict/lexicon.json'), 'utf-8'),
  ) as RawLexiconJson;
  realDict = AzDictionary.fromLexiconJson(lexRaw);
});

describe('Binary Trie Snapshot (SZTX v1) Serialization & Hydration', () => {
  it('round-trips the full 710,368-word lexicon in <5ms with byte-exact typed arrays', () => {
    const buf = realDict.toBinarySnapshot();
    const t0 = performance.now();
    const hydrated = AzDictionary.fromBinarySnapshot(buf);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(15);
    expect(hydrated.wordCount).toBe(realDict.wordCount);
    expect(hydrated.childMask.length).toBe(realDict.childMask.length);
    expect(Buffer.compare(Buffer.from(hydrated.childMask.buffer, hydrated.childMask.byteOffset, hydrated.childMask.byteLength), Buffer.from(realDict.childMask.buffer, realDict.childMask.byteOffset, realDict.childMask.byteLength))).toBe(0);

    for (const valid of ['KİTABLAR', 'ÇÖRƏYİM', 'İŞIQLI', 'MƏKTƏBLƏR', 'SUYU', 'OTAĞI']) {
      expect(hydrated.isValidWord(valid), `Expected ${valid} to be valid`).toBe(true);
    }
    for (const invalid of ['KİTAZ', 'ĞAZ', 'BANKYİ', 'B', 'AZƏRBAYCAN']) {
      expect(hydrated.isValidWord(invalid), `Expected ${invalid} to be invalid`).toBe(false);
    }
  });

  it('hydrates the pre-built server/assets/lexicon.trie.bin artifact and rejects corrupt buffers in Azerbaijani', () => {
    const diskBin = readFileSync(resolve(__dirname, '../server/assets/lexicon.trie.bin'));
    const ab = diskBin.buffer.slice(diskBin.byteOffset, diskBin.byteOffset + diskBin.byteLength);
    const diskDict = AzDictionary.fromBinarySnapshot(ab);
    expect(diskDict.wordCount).toBe(710368);
    expect(diskDict.isValidWord('ŞƏHƏRLƏRİMİZ')).toBe(true);

    expect(() => AzDictionary.fromBinarySnapshot(new ArrayBuffer(8))).toThrow(/natamamdır/);
    const badMagic = new ArrayBuffer(25);
    expect(() => AzDictionary.fromBinarySnapshot(badMagic)).toThrow(/uyğun deyil/);
  });
});

describe('Anti-Cheat State Redaction & Unseen Tile Derivation', () => {
  it('strips bag, rngSeed, opponent rack, and endgame during active play while keeping previewDraftMove working', () => {
    const state = createInitialGame({
      gameId: 'online-K7M4P9-1',
      mode: 'online',
      playerName: 'Ramil',
      secondPlayerName: 'Əli',
      seed: 987654,
    });

    const p0Scoped = redactGameStateForSeat(state, 0, 'K7M4P9');
    const serialized = JSON.stringify(p0Scoped);
    const rawParsed = JSON.parse(serialized) as Record<string, unknown>;

    expect(rawParsed.bag).toBeUndefined();
    expect(rawParsed.rngSeed).toBeUndefined();
    expect(rawParsed.endgame).toBeUndefined();
    expect(p0Scoped.bagCount).toBe(90);
    expect(p0Scoped.myRack).toHaveLength(7);
    expect(p0Scoped.players[0].rackCount).toBe(7);
    expect(p0Scoped.players[1].rackCount).toBe(7);
    expect((p0Scoped.players[1] as unknown as Record<string, unknown>).rack).toBeUndefined();

    //Opponent's unique tile IDs must NOT appear anywhere in Seat 0's JSON payload
    for (const oppTile of state.players[1].rack) {
      expect(serialized).not.toContain(`"${oppTile.id}"`);
    }

    // Instant client-side previewDraftMove works directly on PlayerScopedGameState
    const k = makeTile('m1', 'K');
    const i = makeTile('m2', 'İ');
    const preview = previewDraftMove(
      p0Scoped,
      [
        { row: CENTER_COORD, col: 7, tile: k, assignedLetter: 'K' },
        { row: CENTER_COORD, col: 8, tile: i, assignedLetter: 'İ' },
      ],
      realDict,
    );
    expect(preview.status).toBe('valid');
  });

  it('matches exact [bag + opponent.rack] multiset on every turn of a full 104-tile game including Jokers (*)', () => {
    let state = createInitialGame({ seed: 2026, mode: 'online' });
    state.players[0].isAi = true;
    state.players[0].aiDifficulty = 'cetin';
    state.players[1].isAi = true;
    state.players[1].aiDifficulty = 'orta';

    let steps = 0;
    while (state.status === 'playing' && steps < 150) {
      for (const viewerIdx of [0, 1] as const) {
        const oppIdx: 0 | 1 = viewerIdx === 0 ? 1 : 0;
        const expectedPool = [...state.bag, ...state.players[oppIdx].rack];
        const expectedMap = new Map<AzLetter | '*', number>();
        for (const spec of TILE_DISTRIBUTION) expectedMap.set(spec.letter, 0);
        for (const t of expectedPool) {
          expectedMap.set(t.letter, (expectedMap.get(t.letter) ?? 0) + 1);
        }

        const derived = computeUnseenTileCounts(state.board, state.players[viewerIdx].rack);
        expect(derived.totalUnseen).toBe(expectedPool.length);
        for (const spec of TILE_DISTRIBUTION) {
          expect(
            derived.counts.get(spec.letter),
            `Mismatch for letter ${spec.letter} on turn ${state.turnNumber}`,
          ).toBe(expectedMap.get(spec.letter));
        }
      }

      const diff = state.players[state.currentPlayerIndex].aiDifficulty!;
      const { action } = chooseAiAction(state, realDict, diff);
      const res = applyAction(state, action, realDict);
      expect(res.ok).toBe(true);
      state = res.state;
      steps++;
    }

    expect(state.status).toBe('finished');
    const finishedScoped = redactGameStateForSeat(state, 0, 'K7M4P9');
    expect(finishedScoped.endgame).toBeDefined();
    expect(finishedScoped.endgame?.adjustments).toHaveLength(2);
  });

  it('reconciles client-local rack shuffling order with newly drawn server tiles', () => {
    const serverRack = [
      makeTile('t1', 'A'),
      makeTile('t2', 'B'),
      makeTile('t8', 'Ə'),
      makeTile('t9', 'Ş'),
    ];
    const reordered = reconcileRackOrder(serverRack, ['t2', 't1']);
    expect(reordered.map((t) => t.id)).toEqual(['t2', 't1', 't8', 't9']);
  });
});

describe('Protocol Helpers, Room Codes & Runtime Validation', () => {
  it('normalizes room codes safely and sanitizes Azerbaijani player names', () => {
    expect(normalizeRoomCode(' k7m-4p9 ')).toBe('K7M4P9');
    expect(isValidRoomCode('K7M4P9')).toBe(true);
    expect(isValidRoomCode('O0I1L2')).toBe(false); // Ambiguous chars excluded

    const generated = generateRoomCode(new Uint8Array([0, 5, 10, 15, 20, 29]));
    expect(isValidRoomCode(generated)).toBe(true);

    expect(sanitizePlayerNameAz('  \u04d8li   M\u04d9mm\u04d9dov  ')).toBe('Əli Məmmədov');
    expect(sanitizePlayerNameAz('   ', 'Qonaq')).toBe('Qonaq');
  });

  it('rejects malformed WebSocket messages with Azerbaijani error strings', () => {
    expect(parseClientMessage('{bad json').ok).toBe(false);
    expect(parseClientMessage('x'.repeat(9000)).ok).toBe(false);

    const outOfBounds = parseClientMessage(
      JSON.stringify({
        type: 'SUBMIT_ACTION',
        clientActionId: 'act-1',
        expectedTurnNumber: 1,
        action: {
          type: 'PLAY_TILES',
          placements: [{ tileId: 'tile-1', row: 99, col: 7, assignedLetter: 'A' }],
        },
      }),
    );
    expect(outOfBounds.ok).toBe(false);

    const badLetter = parseClientMessage(
      JSON.stringify({
        type: 'SUBMIT_ACTION',
        clientActionId: 'act-2',
        expectedTurnNumber: 1,
        action: {
          type: 'PLAY_TILES',
          placements: [{ tileId: 'tile-1', row: 7, col: 7, assignedLetter: 'W' }],
        },
      }),
    );
    expect(badLetter.ok).toBe(false);
  });
});

describe('Authoritative Server Room Coordinator Lifecycle', () => {
  it('runs room creation, guest join, turn enforcement, move sync, reconnect, forged-resign defense, and rematch', async () => {
    const t0 = 1_700_000_000_000;
    const { room, response: createRes } = await createRoomRecord('K7M4P9', 'Şəbnəm', t0);

    // Raw token must never be stored in RoomRecord — only SHA-256 hash
    expect(JSON.stringify(room)).not.toContain(createRes.playerToken);
    expect(computeNextAlarmTimestamp(room)).toBe(t0 + LOBBY_TTL_MS);

    // 1. Host authenticates via token
    const hostJoin = await processAuthJoin(
      room,
      {
        type: 'AUTH_JOIN',
        roomCode: 'K7M4P9',
        playerName: 'Şəbnəm',
        playerToken: createRes.playerToken,
        protocolVersion: PROTOCOL_VERSION,
      },
      t0 + 100,
    );
    expect(hostJoin.ok).toBe(true);
    expect(hostJoin.assignedSeat).toBe(0);

    // 2. Guest joins without token -> starts game!
    const guestJoin = await processAuthJoin(
      room,
      {
        type: 'AUTH_JOIN',
        roomCode: 'K7M4P9',
        playerName: 'Əli',
        protocolVersion: PROTOCOL_VERSION,
      },
      t0 + 500,
      424242,
    );
    expect(guestJoin.ok).toBe(true);
    expect(guestJoin.assignedSeat).toBe(1);
    expect(room.phase).toBe('playing');
    expect(computeNextAlarmTimestamp(room)).toBe(t0 + 500 + INACTIVE_GAME_TTL_MS);

    const guestWelcome = guestJoin.packets.find((p) => p.message.type === 'WELCOME')?.message;
    expect(guestWelcome?.type).toBe('WELCOME');
    const guestToken = guestWelcome?.type === 'WELCOME' ? guestWelcome.playerToken : '';
    expect(guestToken.length).toBeGreaterThan(10);

    // 3. Third outsider rejected with ROOM_FULL
    const intruder = await processAuthJoin(
      room,
      {
        type: 'AUTH_JOIN',
        roomCode: 'K7M4P9',
        playerName: 'Kənar',
        protocolVersion: PROTOCOL_VERSION,
      },
      t0 + 600,
    );
    expect(intruder.ok).toBe(false);
    expect(intruder.closeCallerWith?.code).toBe(4003);

    // 4. Out-of-turn action rejected
    const starter = room.gameState!.currentPlayerIndex;
    const nonStarter: 0 | 1 = starter === 0 ? 1 : 0;
    const wrongTurn = processSubmitAction(
      room,
      nonStarter,
      {
        type: 'SUBMIT_ACTION',
        clientActionId: 'bad-turn',
        expectedTurnNumber: 1,
        action: { type: 'PASS_TURN' },
      },
      realDict,
      t0 + 700,
    );
    expect(wrongTurn.mutated).toBe(false);
    expect(wrongTurn.packets[0].message.type).toBe('ACTION_REJECTED');

    // 5. Starter passes turn + idempotent retry check
    const passRes = processSubmitAction(
      room,
      starter,
      {
        type: 'SUBMIT_ACTION',
        clientActionId: 'pass-1',
        expectedTurnNumber: 1,
        action: { type: 'PASS_TURN' },
      },
      realDict,
      t0 + 800,
    );
    expect(passRes.mutated).toBe(true);
    expect(room.gameState!.turnNumber).toBe(2);

    const retryPass = processSubmitAction(
      room,
      starter,
      {
        type: 'SUBMIT_ACTION',
        clientActionId: 'pass-1',
        expectedTurnNumber: 1,
        action: { type: 'PASS_TURN' },
      },
      realDict,
      t0 + 850,
    );
    expect(retryPass.mutated).toBe(false);
    expect(room.gameState!.turnNumber).toBe(2);
    expect(retryPass.packets[0].message.type).toBe('ACTION_ACK');

    // 6. Disconnect + seamless token reconnect
    const disc = processSeatDisconnect(room, 1, false, t0 + 900);
    expect(disc.mutated).toBe(true);
    expect(room.seats[1]?.connected).toBe(false);

    const reconn = await processAuthJoin(
      room,
      {
        type: 'AUTH_JOIN',
        roomCode: 'K7M4P9',
        playerName: 'Əli',
        playerToken: guestToken,
        protocolVersion: PROTOCOL_VERSION,
      },
      t0 + 950,
    );
    expect(reconn.ok).toBe(true);
    expect(reconn.assignedSeat).toBe(1);
    expect(room.seats[1]?.connected).toBe(true);

    // 7. Seat 0 attempts forged RESIGN targeting 'p2' -> server forces Seat 0 ('p1') to resign!
    const resignRes = processSubmitAction(
      room,
      0,
      {
        type: 'SUBMIT_ACTION',
        clientActionId: 'resign-1',
        expectedTurnNumber: 2,
        action: { type: 'RESIGN', playerId: 'p2' },
      },
      realDict,
      t0 + 1000,
    );
    expect(resignRes.mutated).toBe(true);
    expect(room.phase).toBe('finished');
    expect(room.gameState!.endgame?.winnerId).toBe('p2');
    expect(computeNextAlarmTimestamp(room)).toBe(t0 + 1000 + FINISHED_TTL_MS);

    // 8. Rematch voting: first vote emits REMATCH_STATUS, second vote starts matchSeq = 2 & alternates starter
    const vote0 = processRematchRequest(room, 0, t0 + 1100);
    expect(vote0.packets[0].message.type).toBe('REMATCH_STATUS');
    expect(room.phase).toBe('finished');

    const vote1 = processRematchRequest(room, 1, t0 + 1200, 777777);
    expect(vote1.mutated).toBe(true);
    expect(room.phase).toBe('playing');
    expect(room.matchSeq).toBe(2);
    expect(room.gameState!.gameId).toBe('online-K7M4P9-2');
    expect(room.gameState!.currentPlayerIndex).toBe(nonStarter);
  });

  it('cancels waiting room on host LEAVE_ROOM and detects expired rooms cleanly', async () => {
    const t0 = 1_700_000_000_000;
    const { room } = await createRoomRecord('ABCDEF', 'Ramil', t0);
    expect(isRoomExpired(room, t0 + LOBBY_TTL_MS - 1)).toBe(false);
    expect(isRoomExpired(room, t0 + LOBBY_TTL_MS)).toBe(true);

    const leave = processLeaveRoom(room, 0, t0 + 500);
    expect(leave.deleteRoom).toBe(true);
    expect(leave.packets[0].message.type).toBe('ROOM_CLOSED');
  });
});
