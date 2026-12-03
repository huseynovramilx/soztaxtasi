/**
 * Cloudflare Worker entrypoint for SözTaxtası Online Multiplayer.
 *
 * Routes:
 * - `GET  /api/health`             -> Readiness check
 * - `POST /api/rooms`              -> Creates a new 6-char private room & initializes `GameRoomDO`
 * - `GET  /api/rooms/:roomCode/ws` -> Upgrades WebSocket directly into `GameRoomDO`
 */

import {
  ROOM_CODE_LENGTH,
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
  sanitizePlayerNameAz,
  type CreateRoomRequest,
  type CreateRoomResponse,
} from '../../src/core/protocol';
import { GameRoomDO, type Env } from './gameRoom';

export { GameRoomDO };

const DEFAULT_ALLOWED_ORIGINS = [
  'https://huseynovramilx.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];

function resolveCorsOrigin(request: Request, env: Env): string | null {
  const origin = request.headers.get('Origin');
  if (!origin) return '*';

  const configured = env.ALLOWED_ORIGINS
    ? env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;

  if (configured.includes('*') || configured.includes(origin)) {
    return origin;
  }
  return null;
}

function buildCorsHeaders(allowOrigin: string): HeadersInit {
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const corsOrigin = resolveCorsOrigin(request, env);

    if (request.method === 'OPTIONS') {
      if (!corsOrigin) {
        return new Response('İcazə verilməyən mənbə (Origin).', { status: 403 });
      }
      return new Response(null, { status: 204, headers: buildCorsHeaders(corsOrigin) });
    }

    if (!corsOrigin) {
      return Response.json(
        { errorAz: 'Bu mənbədən sorğuya icazə verilmir.' },
        { status: 403 },
      );
    }

    const corsHeaders = buildCorsHeaders(corsOrigin);

    if (request.method === 'GET' && url.pathname === '/api/health') {
      return Response.json(
        { ok: true, service: 'soztaxtasi-realtime' },
        { status: 200, headers: corsHeaders },
      );
    }

    if (request.method === 'POST' && url.pathname === '/api/rooms') {
      let rawHostName = 'Ev sahibi';
      try {
        const text = await request.text();
        if (text.length > 1024) {
          return Response.json(
            { errorAz: 'Sorğu həcmi həddən artıq böyükdür.' },
            { status: 413, headers: corsHeaders },
          );
        }
        if (text.trim()) {
          const body = JSON.parse(text) as Partial<CreateRoomRequest>;
          if (typeof body.hostName === 'string') {
            rawHostName = body.hostName;
          }
        }
      } catch {
        return Response.json(
          { errorAz: 'Sorğu formatı yanlışdır.' },
          { status: 400, headers: corsHeaders },
        );
      }

      const hostName = sanitizePlayerNameAz(rawHostName, 'Ev sahibi');

      // Try up to 5 CSPRNG room codes in case of active collision
      for (let attempt = 0; attempt < 5; attempt++) {
        const randBytes = new Uint8Array(ROOM_CODE_LENGTH);
        crypto.getRandomValues(randBytes);
        const roomCode = generateRoomCode(randBytes);
        const doId = env.GAME_ROOM.idFromName(roomCode);
        const stub = env.GAME_ROOM.get(doId);

        const initRes = await stub.fetch('https://do.internal/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roomCode, hostName }),
        });

        if (initRes.status === 201) {
          const data = (await initRes.json()) as CreateRoomResponse;
          return Response.json(data, { status: 201, headers: corsHeaders });
        }
      }

      return Response.json(
        { errorAz: 'Otaq yaratmaq mümkün olmadı. Zəhmət olmasa yenidən cəhd edin.' },
        { status: 503, headers: corsHeaders },
      );
    }

    // Match GET /api/rooms/:roomCode/ws
    const wsMatch = /^\/api\/rooms\/([^/]+)\/ws$/.exec(url.pathname);
    if (request.method === 'GET' && wsMatch) {
      const normalized = normalizeRoomCode(decodeURIComponent(wsMatch[1]));
      if (!isValidRoomCode(normalized)) {
        return Response.json(
          { errorAz: 'Otaq kodu 6 simvoldan ibarət olmalıdır.' },
          { status: 400, headers: corsHeaders },
        );
      }

      const doId = env.GAME_ROOM.idFromName(normalized);
      const stub = env.GAME_ROOM.get(doId);
      return stub.fetch(request);
    }

    return Response.json(
      { errorAz: 'Marşrut tapılmadı.' },
      { status: 404, headers: corsHeaders },
    );
  },
} satisfies ExportedHandler<Env>;
