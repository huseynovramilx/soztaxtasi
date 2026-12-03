/**
 * Strict runtime payload validation for untrusted HTTP & WebSocket JSON inputs.
 * Returns natural Azerbaijani (`az-Latn-AZ`) error messages on malformed payloads.
 */

import { isAzLetter, type AzLetter } from '../../src/core/alphabet';
import { BOARD_SIZE, RACK_SIZE } from '../../src/core/board';
import type { GameAction } from '../../src/core/engine';
import type { ClientMessage } from '../../src/core/protocol';

export const MAX_WS_MESSAGE_BYTES = 8192;

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function parseGameAction(raw: unknown): { ok: true; action: GameAction } | { ok: false; errorAz: string } {
  if (!isPlainObject(raw) || typeof raw.type !== 'string') {
    return { ok: false, errorAz: 'Gediş məlumatı düzgün formatda deyil.' };
  }

  if (raw.type === 'PASS_TURN') {
    return { ok: true, action: { type: 'PASS_TURN' } };
  }

  if (raw.type === 'RESIGN') {
    const playerId = typeof raw.playerId === 'string' ? raw.playerId.slice(0, 16) : '';
    return { ok: true, action: { type: 'RESIGN', playerId } };
  }

  if (raw.type === 'EXCHANGE_TILES') {
    if (!Array.isArray(raw.tileIds) || raw.tileIds.length === 0 || raw.tileIds.length > RACK_SIZE) {
      return { ok: false, errorAz: 'Dəyişdiriləcək hərflərin siyahısı yanlışdır.' };
    }
    const tileIds: string[] = [];
    for (const id of raw.tileIds) {
      if (typeof id !== 'string' || id.length === 0 || id.length > 32) {
        return { ok: false, errorAz: 'Hərf daşı identifikatoru yanlışdır.' };
      }
      tileIds.push(id);
    }
    return { ok: true, action: { type: 'EXCHANGE_TILES', tileIds } };
  }

  if (raw.type === 'PLAY_TILES') {
    if (
      !Array.isArray(raw.placements) ||
      raw.placements.length === 0 ||
      raw.placements.length > RACK_SIZE
    ) {
      return { ok: false, errorAz: 'Taxtaya qoyulan hərflərin sayı qaydaya uyğun deyil.' };
    }

    const placements: {
      tileId: string;
      row: number;
      col: number;
      assignedLetter?: AzLetter;
    }[] = [];

    for (const item of raw.placements) {
      if (!isPlainObject(item)) {
        return { ok: false, errorAz: 'Yerləşdirmə xanasının məlumatı yanlışdır.' };
      }
      const { tileId, row, col, assignedLetter } = item;
      if (typeof tileId !== 'string' || tileId.length === 0 || tileId.length > 32) {
        return { ok: false, errorAz: 'Hərf daşı identifikatoru yanlışdır.' };
      }
      if (
        typeof row !== 'number' ||
        !Number.isInteger(row) ||
        row < 0 ||
        row >= BOARD_SIZE ||
        typeof col !== 'number' ||
        !Number.isInteger(col) ||
        col < 0 ||
        col >= BOARD_SIZE
      ) {
        return { ok: false, errorAz: 'Hərf koordinatları taxtanın hüdudlarından kənardadır.' };
      }
      if (assignedLetter !== undefined) {
        if (typeof assignedLetter !== 'string' || !isAzLetter(assignedLetter)) {
          return { ok: false, errorAz: 'Seçilmiş hərf Azərbaycan əlifbasına uyğun deyil.' };
        }
        placements.push({ tileId, row, col, assignedLetter });
      } else {
        placements.push({ tileId, row, col });
      }
    }

    return { ok: true, action: { type: 'PLAY_TILES', placements } };
  }

  return { ok: false, errorAz: 'Naməlum gediş növü göndərildi.' };
}

export function parseClientMessage(
  rawText: string,
): { ok: true; message: ClientMessage } | { ok: false; errorAz: string } {
  if (rawText.length > MAX_WS_MESSAGE_BYTES) {
    return { ok: false, errorAz: 'Göndərilən mesajın həcmi həddən artıq böyükdür.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, errorAz: 'Mesaj formatı oxuna bilmədi (JSON xətası).' };
  }

  if (!isPlainObject(parsed) || typeof parsed.type !== 'string') {
    return { ok: false, errorAz: 'Mesaj başlığı yanlışdır.' };
  }

  switch (parsed.type) {
    case 'PING':
      return { ok: true, message: { type: 'PING' } };

    case 'REMATCH_REQUEST':
      return { ok: true, message: { type: 'REMATCH_REQUEST' } };

    case 'LEAVE_ROOM':
      return { ok: true, message: { type: 'LEAVE_ROOM' } };

    case 'AUTH_JOIN': {
      if (typeof parsed.roomCode !== 'string' || typeof parsed.playerName !== 'string') {
        return { ok: false, errorAz: 'Qoşulma məlumatları tam deyil.' };
      }
      if (typeof parsed.protocolVersion !== 'number') {
        return { ok: false, errorAz: 'Protokol versiyası göstərilməyib.' };
      }
      let playerToken: string | undefined;
      if (parsed.playerToken !== undefined) {
        if (typeof parsed.playerToken !== 'string' || parsed.playerToken.length > 128) {
          return { ok: false, errorAz: 'Sessiya açarı yanlışdır.' };
        }
        playerToken = parsed.playerToken;
      }
      return {
        ok: true,
        message: {
          type: 'AUTH_JOIN',
          roomCode: parsed.roomCode.slice(0, 16),
          playerName: parsed.playerName.slice(0, 40),
          playerToken,
          protocolVersion: parsed.protocolVersion,
        },
      };
    }

    case 'SUBMIT_ACTION': {
      if (
        typeof parsed.clientActionId !== 'string' ||
        parsed.clientActionId.length === 0 ||
        parsed.clientActionId.length > 64
      ) {
        return { ok: false, errorAz: 'Gediş identifikatoru yanlışdır.' };
      }
      if (
        typeof parsed.expectedTurnNumber !== 'number' ||
        !Number.isInteger(parsed.expectedTurnNumber) ||
        parsed.expectedTurnNumber < 1
      ) {
        return { ok: false, errorAz: 'Növbə nömrəsi yanlışdır.' };
      }
      const actionRes = parseGameAction(parsed.action);
      if (!actionRes.ok) {
        return actionRes;
      }
      return {
        ok: true,
        message: {
          type: 'SUBMIT_ACTION',
          clientActionId: parsed.clientActionId,
          expectedTurnNumber: parsed.expectedTurnNumber,
          action: actionRes.action,
        },
      };
    }

    default:
      return { ok: false, errorAz: 'Dəstəklənməyən mesaj növü.' };
  }
}
