import http from 'http';
import express from 'express';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import {
  Awareness,
  encodeAwarenessUpdate,
  applyAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness';
import { initDb, pool } from './db';
import { getOrLoadDoc, evictDoc } from './yjsStore';
import { createRedisClient } from './redisConfig';
import { evalRouter } from './routes/eval';
import { collabRouter } from './routes/collab';
import { aiRouter } from './routes/ai';
import { JWT_SECRET, type AuthClaims, type BoardRole } from './middleware/auth';

const PORT = Number(process.env.PORT || 4000);

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;

interface RoomClient {
  ws: WebSocket;
  userId: string;
  role: BoardRole;
  clientIds: Set<number>;
}

interface BoardRoom {
  boardId: string;
  doc: Y.Doc;
  awareness: Awareness;
  clients: Set<RoomClient>;
  docObserver?: (update: Uint8Array, origin: unknown) => void;
}

const rooms = new Map<string, BoardRoom>();
const evictionTimers = new Map<string, ReturnType<typeof setTimeout>>();
const ROOM_EVICT_GRACE_MS = 60_000;

function canWriteBoard(role: BoardRole): boolean {
  return role === 'owner' || role === 'editor';
}

function toUint8Array(raw: RawData): Uint8Array {
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) return new Uint8Array(Buffer.concat(raw));
  return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
}

function sendBinary(ws: WebSocket, data: Uint8Array): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(data, { binary: true });
  }
}

function broadcastBinary(room: BoardRoom, data: Uint8Array, exclude?: WebSocket): void {
  for (const client of room.clients) {
    if (client.ws !== exclude && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(data, { binary: true });
    }
  }
}

async function getOrCreateRoom(boardId: string): Promise<BoardRoom> {
  const pendingEvict = evictionTimers.get(boardId);
  if (pendingEvict) {
    clearTimeout(pendingEvict);
    evictionTimers.delete(boardId);
  }

  const existing = rooms.get(boardId);
  if (existing) return existing;

  const doc = await getOrLoadDoc(boardId);
  const awareness = new Awareness(doc);
  const room: BoardRoom = {
    boardId,
    doc,
    awareness,
    clients: new Set<RoomClient>(),
  };

  const docObserver = (update: Uint8Array, origin: unknown) => {
    if (origin === 'ws-sync' || !update.byteLength) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    broadcastBinary(room, encoding.toUint8Array(encoder));
  };

  const awarenessObserver = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown
  ) => {
    if (origin === 'ws-awareness') return;
    const changedIds = [...changes.added, ...changes.updated, ...changes.removed];
    if (changedIds.length === 0) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_AWARENESS);
    encoding.writeVarUint8Array(encoder, encodeAwarenessUpdate(awareness, changedIds));
    broadcastBinary(room, encoding.toUint8Array(encoder));
  };

  doc.on('update', docObserver);
  awareness.on('update', awarenessObserver);
  room.docObserver = docObserver;

  rooms.set(boardId, room);
  return room;
}

function extractToken(req: http.IncomingMessage, url: URL): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice('Bearer '.length).trim();
  }
  const queryToken = url.searchParams.get('token');
  return queryToken ? queryToken.trim() : null;
}

const AI_UPDATE_CHANNEL = 'mirro:board-updates';

async function main() {
  await initDb();

  // Subscribe to AI worker Yjs deltas so live rooms receive atomic updates
  const aiSubscriber = createRedisClient();
  aiSubscriber.on('error', (err) => {
    console.error('[redis-sub] error:', err.message);
  });
  await aiSubscriber.subscribe(AI_UPDATE_CHANNEL);
  aiSubscriber.on('message', (channel, message) => {
    if (channel !== AI_UPDATE_CHANNEL) return;
    try {
      const parsed = JSON.parse(message) as { boardId?: string; update?: string };
      if (!parsed.boardId || !parsed.update) return;
      const room = rooms.get(parsed.boardId);
      if (!room) return;
      Y.applyUpdate(room.doc, Buffer.from(parsed.update, 'base64'), 'ai-worker-pubsub');
    } catch (err) {
      console.error('[redis-sub] failed to apply AI update:', err);
    }
  });

  const app = express();
  app.use(cors());
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'mirro-server', activeRooms: rooms.size });
  });

  app.use('/api', evalRouter);
  app.use('/api', collabRouter);
  app.use('/api', aiRouter);

  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err?.code === '22P02') {
      res.status(400).json({ error: 'Invalid identifier format' });
      return;
    }
    console.error('[server] unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    const rawUrl = req.url || '/';
    const url = new URL(rawUrl, `http://${req.headers.host || 'localhost'}`);
    const match = url.pathname.match(/^\/yjs\/([^/]+)$/);
    if (!match) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const boardId = decodeURIComponent(match[1]);
    const token = extractToken(req, url);
    if (!token) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    let claims: AuthClaims;
    try {
      claims = jwt.verify(token, JWT_SECRET) as AuthClaims;
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    if (claims.boardId !== boardId) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      void attachClient(ws, boardId, claims);
    });
  });

  async function attachClient(ws: WebSocket, boardId: string, claims: AuthClaims): Promise<void> {
    const room = await getOrCreateRoom(boardId);
    const client: RoomClient = {
      ws,
      userId: claims.userId,
      role: claims.role,
      clientIds: new Set<number>(),
    };
    room.clients.add(client);

    // 1. Initial Yjs Sync Step 1
    const syncEncoder = encoding.createEncoder();
    encoding.writeVarUint(syncEncoder, MSG_SYNC);
    syncProtocol.writeSyncStep1(syncEncoder, room.doc);
    sendBinary(ws, encoding.toUint8Array(syncEncoder));

    // 2. Initial Awareness state (cursors, names, roles)
    const states = Array.from(room.awareness.getStates().keys());
    if (states.length > 0) {
      const awarenessEncoder = encoding.createEncoder();
      encoding.writeVarUint(awarenessEncoder, MSG_AWARENESS);
      encoding.writeVarUint8Array(awarenessEncoder, encodeAwarenessUpdate(room.awareness, states));
      sendBinary(ws, encoding.toUint8Array(awarenessEncoder));
    }

    ws.on('message', (raw: RawData) => {
      try {
        const payload = toUint8Array(raw);
        if (payload.byteLength === 0) return;

        const decoder = decoding.createDecoder(payload);
        const msgType = decoding.readVarUint(decoder);

        if (msgType === MSG_SYNC) {
          const syncType = decoding.peekVarUint(decoder);
          // Reject incoming Update (2) for viewer/commenter
          if (syncType === syncProtocol.messageYjsUpdate && !canWriteBoard(client.role)) {
            ws.close(4003, 'Forbidden: read-only role');
            return;
          }
          // Allow initial SyncStep2 handshake for read-only roles without applying client-authored mutations
          if (syncType === syncProtocol.messageYjsSyncStep2 && !canWriteBoard(client.role)) {
            return;
          }

          const replyEncoder = encoding.createEncoder();
          encoding.writeVarUint(replyEncoder, MSG_SYNC);
          syncProtocol.readSyncMessage(decoder, replyEncoder, room.doc, 'ws-sync');

          if (encoding.length(replyEncoder) > 1) {
            sendBinary(ws, encoding.toUint8Array(replyEncoder));
          }
          return;
        }

        if (msgType === MSG_AWARENESS) {
          const update = decoding.readVarUint8Array(decoder);
          const beforeIds = new Set(room.awareness.getStates().keys());
          applyAwarenessUpdate(room.awareness, update, 'ws-awareness');
          for (const id of room.awareness.getStates().keys()) {
            if (!beforeIds.has(id)) {
              client.clientIds.add(id);
            }
          }
          const outEncoder = encoding.createEncoder();
          encoding.writeVarUint(outEncoder, MSG_AWARENESS);
          encoding.writeVarUint8Array(outEncoder, update);
          broadcastBinary(room, encoding.toUint8Array(outEncoder), ws);
        }
      } catch (err) {
        console.error(`[ws] malformed frame board=${boardId} user=${client.userId}:`, err);
        ws.close(4000, 'Malformed frame');
      }
    });

    ws.on('close', (code, reason) => {
      console.log(
        `[ws] closed board=${boardId} user=${client.userId} role=${client.role} code=${code} reason=${reason.toString()}`
      );
      room.clients.delete(client);
      if (client.clientIds.size > 0) {
        removeAwarenessStates(room.awareness, Array.from(client.clientIds), 'ws-disconnect');
      }
      if (room.clients.size === 0 && room.docObserver) {
        room.doc.off('update', room.docObserver);
        room.awareness.destroy();
        rooms.delete(boardId);
        const timer = setTimeout(() => {
          evictionTimers.delete(boardId);
          if (!rooms.has(boardId)) {
            void evictDoc(boardId);
          }
        }, ROOM_EVICT_GRACE_MS);
        evictionTimers.set(boardId, timer);
      }
    });
  }

  server.listen(PORT, () => {
    console.log(`Mirro server + /yjs WS listening on http://localhost:${PORT}`);
  });

  const shutdown = (signal: string) => {
    console.log(`[server] received ${signal}, shutting down...`);
    for (const timer of evictionTimers.values()) {
      clearTimeout(timer);
    }
    evictionTimers.clear();
    wss.close();
    server.close(() => {
      void aiSubscriber.quit().catch(() => {});
      void pool.end().catch(() => {}).finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
