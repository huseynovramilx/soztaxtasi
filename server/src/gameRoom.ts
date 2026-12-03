/**
 * Cloudflare SQLite-backed Durable Object (`GameRoomDO`) with WebSocket Hibernation
 * for SözTaxtası Online Multiplayer ("Dostla Oyna").
 *
 * 1 Room = 1 Single-Threaded Authoritative Durable Object.
 */

import { DurableObject } from 'cloudflare:workers';
import type { ServerMessage } from '../../src/core/protocol';
import { getEmptyActionDictionary, getServerDictionary } from './dictionaryLoader';
import {
  computeNextAlarmTimestamp,
  createRoomRecord,
  isRoomExpired,
  processAuthJoin,
  processLeaveRoom,
  processRematchRequest,
  processSeatDisconnect,
  processSubmitAction,
  type OutboundPacket,
  type RoomRecord,
} from './roomCoordinator';
import { parseClientMessage } from './validation';

export interface Env {
  GAME_ROOM: DurableObjectNamespace<GameRoomDO>;
  ASSETS: Fetcher;
  ALLOWED_ORIGINS?: string;
}

interface SocketAttachment {
  seatIndex: 0 | 1 | null;
}

export class GameRoomDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Edge-level heartbeat response: replies to client PINGs without waking a hibernating DO!
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('{"type":"PING"}', '{"type":"PONG"}'),
    );
  }

  private getSocketAttachment(ws: WebSocket): SocketAttachment {
    try {
      const raw = ws.deserializeAttachment() as SocketAttachment | null;
      if (raw && (raw.seatIndex === 0 || raw.seatIndex === 1 || raw.seatIndex === null)) {
        return raw;
      }
    } catch {
      // Ignore malformed attachment
    }
    return { seatIndex: null };
  }

  private setSocketAttachment(ws: WebSocket, attachment: SocketAttachment): void {
    ws.serializeAttachment(attachment);
  }

  private hasRoomTable(): boolean {
    const cursor = this.ctx.storage.sql.exec(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'room_state'",
    );
    return cursor.toArray().length > 0;
  }

  private readRoomFromSql(): RoomRecord | null {
    if (!this.hasRoomTable()) return null;
    const rows = this.ctx.storage.sql
      .exec('SELECT payload FROM room_state WHERE id = 1')
      .toArray();
    if (rows.length === 0) return null;
    const payload = rows[0].payload;
    if (typeof payload !== 'string') return null;

    let room: RoomRecord;
    try {
      room = JSON.parse(payload) as RoomRecord;
    } catch {
      return null;
    }

    // Reconcile connected flags against currently attached hibernatable WebSockets
    let seat0Live = false;
    let seat1Live = false;
    for (const sock of this.ctx.getWebSockets()) {
      const att = this.getSocketAttachment(sock);
      if (att.seatIndex === 0) seat0Live = true;
      if (att.seatIndex === 1) seat1Live = true;
    }
    room.seats[0].connected = seat0Live;
    if (room.seats[1]) {
      room.seats[1].connected = seat1Live;
    }

    return room;
  }

  private async saveRoomToSql(room: RoomRecord): Promise<void> {
    this.ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS room_state (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL)',
    );
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO room_state (id, payload) VALUES (1, ?)',
      JSON.stringify(room),
    );
    await this.ctx.storage.setAlarm(computeNextAlarmTimestamp(room));
  }

  private sendJson(ws: WebSocket, msg: ServerMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // Ignore closed/broken socket write errors
    }
  }

  private dispatchPackets(callerWs: WebSocket, packets: readonly OutboundPacket[]): void {
    const sockets = this.ctx.getWebSockets();
    for (const pkt of packets) {
      if (pkt.target === 'caller') {
        this.sendJson(callerWs, pkt.message);
        continue;
      }
      for (const sock of sockets) {
        const { seatIndex } = this.getSocketAttachment(sock);
        if (pkt.target === 'seat0' && seatIndex === 0) {
          this.sendJson(sock, pkt.message);
        } else if (pkt.target === 'seat1' && seatIndex === 1) {
          this.sendJson(sock, pkt.message);
        } else if (pkt.target === 'both' && (seatIndex === 0 || seatIndex === 1)) {
          this.sendJson(sock, pkt.message);
        }
      }
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const now = Date.now();

    // Internal RPC/HTTP endpoint called by Worker router on POST /api/rooms
    if (request.method === 'POST' && url.pathname === '/init') {
      const existing = this.readRoomFromSql();
      if (existing && !isRoomExpired(existing, now)) {
        return Response.json(
          { errorAz: 'Otaq kodu artıq istifadədədir.' },
          { status: 409 },
        );
      }
      if (existing) {
        await this.ctx.storage.deleteAll();
      }

      const body = (await request.json()) as { roomCode: string; hostName: string };
      const { room, response } = await createRoomRecord(body.roomCode, body.hostName, now);
      await this.saveRoomToSql(room);
      return Response.json(response, { status: 201 });
    }

    // WebSocket upgrade for /ws
    const upgradeHeader = request.headers.get('Upgrade');
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
      return Response.json(
        { errorAz: 'WebSocket bağlantısı tələb olunur.' },
        { status: 426 },
      );
    }

    const room = this.readRoomFromSql();
    if (!room || isRoomExpired(room, now)) {
      if (room) {
        await this.ctx.storage.deleteAll();
      }
      // Transiently accept without registering hibernation or SQLite state so the browser
      // receives a structured Azerbaijani ERROR message before closing with 4004.
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.accept();
      this.sendJson(server, {
        type: 'ERROR',
        code: 'ROOM_NOT_FOUND',
        messageAz: 'Otaq tapılmadı və ya gözləmə vaxtı bitib.',
        fatal: true,
      });
      server.close(4004, 'ROOM_NOT_FOUND');
      return new Response(null, { status: 101, webSocket: client });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    this.setSocketAttachment(server, { seatIndex: null });
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, rawMessage: string | ArrayBuffer): Promise<void> {
    const now = Date.now();
    const text =
      typeof rawMessage === 'string'
        ? rawMessage
        : new TextDecoder().decode(rawMessage);

    const parsed = parseClientMessage(text);
    if (!parsed.ok) {
      this.sendJson(ws, {
        type: 'ERROR',
        code: 'PROTOCOL_ERROR',
        messageAz: parsed.errorAz,
        fatal: false,
      });
      return;
    }

    const msg = parsed.message;
    if (msg.type === 'PING') {
      this.sendJson(ws, { type: 'PONG' });
      return;
    }

    const room = this.readRoomFromSql();
    if (!room || isRoomExpired(room, now)) {
      if (room) {
        await this.ctx.storage.deleteAll();
      }
      this.sendJson(ws, {
        type: 'ERROR',
        code: 'ROOM_EXPIRED',
        messageAz: 'Otağın vaxtı bitib.',
        fatal: true,
      });
      ws.close(4004, 'ROOM_EXPIRED');
      return;
    }

    if (msg.type === 'AUTH_JOIN') {
      const outcome = await processAuthJoin(room, msg, now);
      if (outcome.ok && outcome.assignedSeat !== null) {
        const assignedSeat = outcome.assignedSeat;
        // Supersede any stale connection previously holding this seat
        for (const other of this.ctx.getWebSockets()) {
          if (other !== ws && this.getSocketAttachment(other).seatIndex === assignedSeat) {
            this.setSocketAttachment(other, { seatIndex: null });
            this.sendJson(other, {
              type: 'ERROR',
              code: 'UNAUTHORIZED',
              messageAz: 'Bu sessiya başqa pəncərədə davam etdirildi.',
              fatal: true,
            });
            try {
              other.close(4001, 'SUPERSEDED');
            } catch {
              // Ignore
            }
          }
        }
        this.setSocketAttachment(ws, { seatIndex: assignedSeat });
        await this.saveRoomToSql(room);
      }

      this.dispatchPackets(ws, outcome.packets);
      if (outcome.closeCallerWith) {
        try {
          ws.close(outcome.closeCallerWith.code, outcome.closeCallerWith.reason);
        } catch {
          // Ignore
        }
      }
      return;
    }

    // All subsequent messages require an authenticated seat
    const { seatIndex } = this.getSocketAttachment(ws);
    if (seatIndex === null) {
      this.sendJson(ws, {
        type: 'ERROR',
        code: 'UNAUTHORIZED',
        messageAz: 'Əvvəlcə otağa qoşulma təsdiqi göndərilməlidir.',
        fatal: true,
      });
      ws.close(4001, 'UNAUTHENTICATED');
      return;
    }

    if (msg.type === 'SUBMIT_ACTION') {
      let dict;
      try {
        dict =
          msg.action.type === 'PLAY_TILES'
            ? await getServerDictionary(this.env.ASSETS)
            : getEmptyActionDictionary();
      } catch {
        this.sendJson(ws, {
          type: 'ERROR',
          code: 'INVALID_ACTION',
          messageAz: 'Server lüğəti hazırda əlçatan deyil. Bir neçə saniyə sonra yenidən cəhd edin.',
          fatal: false,
        });
        return;
      }

      const result = processSubmitAction(room, seatIndex, msg, dict, now);
      if (result.mutated) {
        await this.saveRoomToSql(room);
      }
      this.dispatchPackets(ws, result.packets);
      return;
    }

    if (msg.type === 'REMATCH_REQUEST') {
      const result = processRematchRequest(room, seatIndex, now);
      if (result.mutated) {
        await this.saveRoomToSql(room);
      }
      this.dispatchPackets(ws, result.packets);
      return;
    }

    if (msg.type === 'LEAVE_ROOM') {
      this.setSocketAttachment(ws, { seatIndex: null });
      const result = processLeaveRoom(room, seatIndex, now);
      this.dispatchPackets(ws, result.packets);

      if (result.deleteRoom) {
        for (const sock of this.ctx.getWebSockets()) {
          try {
            sock.close(1000, 'ROOM_CANCELLED');
          } catch {
            // Ignore
          }
        }
        await this.ctx.storage.deleteAll();
      } else if (result.mutated) {
        await this.saveRoomToSql(room);
        try {
          ws.close(1000, 'LEFT_ROOM');
        } catch {
          // Ignore
        }
      }
    }
  }

  private async handleSocketTermination(ws: WebSocket): Promise<void> {
    const { seatIndex } = this.getSocketAttachment(ws);
    if (seatIndex === null) return;
    this.setSocketAttachment(ws, { seatIndex: null });

    const room = this.readRoomFromSql();
    if (!room) return;

    let otherActiveForSameSeat = false;
    for (const sock of this.ctx.getWebSockets()) {
      if (sock !== ws && this.getSocketAttachment(sock).seatIndex === seatIndex) {
        otherActiveForSameSeat = true;
        break;
      }
    }

    const result = processSeatDisconnect(room, seatIndex, otherActiveForSameSeat, Date.now());
    if (result.mutated) {
      await this.saveRoomToSql(room);
      this.dispatchPackets(ws, result.packets);
    }
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleSocketTermination(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleSocketTermination(ws);
  }

  override async alarm(): Promise<void> {
    const room = this.readRoomFromSql();
    if (!room) {
      await this.ctx.storage.deleteAll();
      return;
    }

    const now = Date.now();
    if (isRoomExpired(room, now)) {
      for (const sock of this.ctx.getWebSockets()) {
        this.sendJson(sock, {
          type: 'ROOM_CLOSED',
          reasonAz: 'Qeyri-aktivlik müddəti bitdiyi üçün otaq bağlandı.',
        });
        try {
          sock.close(4000, 'ROOM_EXPIRED');
        } catch {
          // Ignore
        }
      }
      await this.ctx.storage.deleteAll();
      return;
    }

    await this.ctx.storage.setAlarm(computeNextAlarmTimestamp(room));
  }
}
