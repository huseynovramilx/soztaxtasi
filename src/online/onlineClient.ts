/**
 * Browser HTTP + auto-reconnecting WebSocket client for SözTaxtası Online Multiplayer.
 *
 * Features:
 * - Zero-English error localization (`az-Latn-AZ`)
 * - Secret `playerToken` sent strictly inside `AUTH_JOIN` WebSocket payload (never in URLs)
 * - Exponential backoff reconnection + instant recovery on mobile `online` / `visibilitychange`
 * - 25-second edge heartbeat (`{"type":"PING"}`) compatible with Cloudflare WebSocket Hibernation
 */

import type { GameAction } from '../core/engine';
import {
  PROTOCOL_VERSION,
  normalizeRoomCode,
  type ClientMessage,
  type CreateRoomResponse,
  type ServerMessage,
} from '../core/protocol';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'closed';

const HEARTBEAT_INTERVAL_MS = 25_000;
const FATAL_CLOSE_CODES = new Set([1000, 4000, 4001, 4002, 4003, 4004]);

export function getMultiplayerBaseUrl(): string {
  const envUrl = (import.meta.env.VITE_MULTIPLAYER_URL as string | undefined)
    ?.trim()
    .replace(/\/+$/, '');
  if (envUrl) return envUrl;

  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return `http://${host}:8787`;
    }
  }
  return '';
}

function toWebSocketBaseUrl(httpBaseUrl: string): string {
  if (httpBaseUrl.startsWith('https://')) {
    return `wss://${httpBaseUrl.slice('https://'.length)}`;
  }
  if (httpBaseUrl.startsWith('http://')) {
    return `ws://${httpBaseUrl.slice('http://'.length)}`;
  }
  return httpBaseUrl;
}

export async function createOnlineRoom(hostName: string): Promise<CreateRoomResponse> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('İnternet bağlantısı yoxdur. Onlayn oyun üçün şəbəkəni yoxlayın.');
  }

  const baseUrl = getMultiplayerBaseUrl();
  if (!baseUrl) {
    throw new Error('Onlayn server ünvanı hələ tənzimlənməyib.');
  }

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostName }),
    });
  } catch {
    throw new Error(
      'Onlayn serverlə əlaqə yaratmaq mümkün olmadı. Zəhmət olmasa bir az sonra yenidən cəhd edin.',
    );
  }

  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    // Ignore non-JSON error body
  }

  if (!res.ok) {
    const errObj = payload as { errorAz?: string } | null;
    throw new Error(
      errObj?.errorAz ?? `Otaq yaradılarkən xəta baş verdi (HTTP ${res.status}).`,
    );
  }

  return payload as CreateRoomResponse;
}

export interface OnlineRoomSocketCallbacks {
  onConnectionStateChange: (state: ConnectionState) => void;
  onServerMessage: (msg: ServerMessage) => void;
}

export class OnlineRoomSocket {
  readonly roomCode: string;
  private playerName: string;
  private playerToken?: string;
  private readonly wsUrl: string;
  private readonly callbacks: OnlineRoomSocketCallbacks;

  private ws: WebSocket | null = null;
  private disposed = false;
  private fatalStopped = false;
  private authenticated = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private pendingAction: Extract<ClientMessage, { type: 'SUBMIT_ACTION' }> | null = null;

  constructor(opts: {
    roomCode: string;
    playerName: string;
    playerToken?: string;
    callbacks: OnlineRoomSocketCallbacks;
  }) {
    const baseUrl = getMultiplayerBaseUrl();
    if (!baseUrl) {
      throw new Error('Onlayn server ünvanı hələ tənzimlənməyib.');
    }
    this.roomCode = normalizeRoomCode(opts.roomCode);
    this.playerName = opts.playerName;
    this.playerToken = opts.playerToken;
    this.wsUrl = `${toWebSocketBaseUrl(baseUrl)}/api/rooms/${encodeURIComponent(this.roomCode)}/ws`;
    this.callbacks = opts.callbacks;

    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleNetworkResume);
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }

    this.connect(false);
  }

  private handleNetworkResume = (): void => {
    if (this.disposed || this.fatalStopped) return;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED) {
      this.clearReconnectTimer();
      this.reconnectAttempt = 0;
      this.connect(true);
    }
  };

  private handleVisibilityChange = (): void => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    this.handleNetworkResume();
  };

  private connect(isReconnect: boolean): void {
    if (this.disposed || this.fatalStopped) return;
    this.authenticated = false;
    this.callbacks.onConnectionStateChange(isReconnect ? 'reconnecting' : 'connecting');

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.wsUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.disposed || this.ws !== socket) {
        socket.close();
        return;
      }
      this.sendRaw({
        type: 'AUTH_JOIN',
        roomCode: this.roomCode,
        playerName: this.playerName,
        playerToken: this.playerToken,
        protocolVersion: PROTOCOL_VERSION,
      });
      this.startHeartbeat();
    };

    socket.onmessage = (ev) => {
      if (this.disposed || this.ws !== socket) return;
      if (typeof ev.data !== 'string') return;

      let msg: ServerMessage;
      try {
        msg = JSON.parse(ev.data) as ServerMessage;
      } catch {
        return;
      }

      if (msg.type === 'PONG') {
        return;
      }

      if (msg.type === 'WELCOME') {
        this.playerToken = msg.playerToken;
        this.authenticated = true;
        this.reconnectAttempt = 0;
        this.callbacks.onConnectionStateChange('connected');

        if (this.pendingAction) {
          this.sendRaw(this.pendingAction);
        }
      } else if (msg.type === 'ACTION_ACK' || msg.type === 'ACTION_REJECTED') {
        if (this.pendingAction?.clientActionId === msg.clientActionId) {
          this.pendingAction = null;
        }
      } else if (msg.type === 'ROOM_CLOSED' || (msg.type === 'ERROR' && msg.fatal)) {
        this.fatalStopped = true;
        this.pendingAction = null;
      }

      this.callbacks.onServerMessage(msg);
    };

    socket.onerror = () => {
      // Handled in onclose
    };

    socket.onclose = (ev) => {
      if (this.ws === socket) {
        this.ws = null;
      }
      this.authenticated = false;
      this.stopHeartbeat();

      if (this.disposed) {
        this.callbacks.onConnectionStateChange('closed');
        return;
      }

      if (this.fatalStopped || FATAL_CLOSE_CODES.has(ev.code)) {
        this.fatalStopped = true;
        this.callbacks.onConnectionStateChange('closed');
        return;
      }

      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.fatalStopped || this.reconnectTimer !== null) return;
    this.callbacks.onConnectionStateChange('reconnecting');
    const delay = Math.min(5000, 600 * Math.pow(1.8, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect(true);
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        // Exact string '{"type":"PING"}' matches Cloudflare DO setWebSocketAutoResponse
        this.ws.send('{"type":"PING"}');
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private sendRaw(msg: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  submitAction(action: GameAction, expectedTurnNumber: number): string {
    const clientActionId = crypto.randomUUID();
    const packet: Extract<ClientMessage, { type: 'SUBMIT_ACTION' }> = {
      type: 'SUBMIT_ACTION',
      clientActionId,
      expectedTurnNumber,
      action,
    };
    this.pendingAction = packet;
    if (this.authenticated) {
      this.sendRaw(packet);
    }
    return clientActionId;
  }

  requestRematch(): void {
    if (this.authenticated) {
      this.sendRaw({ type: 'REMATCH_REQUEST' });
    }
  }

  leaveRoomAndDispose(): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.authenticated) {
      this.sendRaw({ type: 'LEAVE_ROOM' });
    }
    this.dispose();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pendingAction = null;
    this.clearReconnectTimer();
    this.stopHeartbeat();

    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleNetworkResume);
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }

    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      try {
        sock.close(1000, 'CLIENT_DISPOSED');
      } catch {
        // Ignore
      }
    }
    this.callbacks.onConnectionStateChange('closed');
  }
}
