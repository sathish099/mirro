import * as Y from 'yjs';
import { pool } from './db';

const docs = new Map<string, Y.Doc>();
const loadingDocs = new Map<string, Promise<Y.Doc>>();
const updateCounts = new Map<string, number>();
const persistQueues = new Map<string, Promise<void>>();
const compactionLocks = new Map<string, Promise<void>>();
const persistListeners = new Map<string, (update: Uint8Array, origin: unknown) => void>();
const SNAPSHOT_EVERY = 50;

async function compactSnapshot(boardId: string, doc: Y.Doc, lastUpdateId: number): Promise<void> {
  const prev = compactionLocks.get(boardId) ?? Promise.resolve();
  const next = prev.then(async () => {
    const fullState = Y.encodeStateAsUpdate(doc);
    await pool.query(
      `INSERT INTO board_snapshots (board_id, snapshot_data, last_update_id)
       VALUES ($1, $2, $3)`,
      [boardId, Buffer.from(fullState), lastUpdateId]
    );
  });
  compactionLocks.set(boardId, next.catch(() => {}));
  await next;
}

export async function getOrLoadDoc(boardId: string): Promise<Y.Doc> {
  const existing = docs.get(boardId);
  if (existing) return existing;

  const inflight = loadingDocs.get(boardId);
  if (inflight) return inflight;

  const loadPromise = (async () => {
    const doc = new Y.Doc();
    doc.getMap<Y.Map<any>>('objects');

    const snapRes = await pool.query(
      `SELECT snapshot_data, last_update_id
       FROM board_snapshots
       WHERE board_id = $1
       ORDER BY id DESC LIMIT 1`,
      [boardId]
    );

    let lastUpdateId = 0;
    if (snapRes.rows.length > 0) {
      Y.applyUpdate(doc, snapRes.rows[0].snapshot_data);
      lastUpdateId = Number(snapRes.rows[0].last_update_id);
    }

    const updRes = await pool.query(
      `SELECT id, update_data
       FROM board_updates
       WHERE board_id = $1 AND id > $2
       ORDER BY id ASC`,
      [boardId, lastUpdateId]
    );
    for (const row of updRes.rows) {
      Y.applyUpdate(doc, row.update_data);
      lastUpdateId = Number(row.id);
    }

    const persistListener = (update: Uint8Array, origin: unknown) => {
      if (!update.byteLength || origin === 'ai-worker-pubsub') return;
      const prev = persistQueues.get(boardId) ?? Promise.resolve();
      const next = prev
        .then(async () => {
          const res = await pool.query(
            `INSERT INTO board_updates (board_id, update_data)
             VALUES ($1, $2)
             RETURNING id`,
            [boardId, Buffer.from(update)]
          );
          const latestId = Number(res.rows[0].id);
          const count = (updateCounts.get(boardId) ?? 0) + 1;
          updateCounts.set(boardId, count);

          if (count >= SNAPSHOT_EVERY) {
            updateCounts.set(boardId, 0);
            await compactSnapshot(boardId, doc, latestId);
          }
        })
        .catch((err) => {
          console.error(`[yjsStore] failed to persist update for board=${boardId}:`, err);
        });
      persistQueues.set(boardId, next);
    };

    doc.on('update', persistListener);
    persistListeners.set(boardId, persistListener);
    docs.set(boardId, doc);
    return doc;
  })().finally(() => {
    loadingDocs.delete(boardId);
  });

  loadingDocs.set(boardId, loadPromise);
  return loadPromise;
}

export async function evictDoc(boardId: string): Promise<void> {
  const doc = docs.get(boardId);
  if (!doc) return;

  const pendingPersist = persistQueues.get(boardId);
  if (pendingPersist) await pendingPersist.catch(() => {});
  const pendingCompact = compactionLocks.get(boardId);
  if (pendingCompact) await pendingCompact.catch(() => {});

  const listener = persistListeners.get(boardId);
  if (listener) {
    doc.off('update', listener);
    persistListeners.delete(boardId);
  }

  docs.delete(boardId);
  updateCounts.delete(boardId);
  persistQueues.delete(boardId);
  compactionLocks.delete(boardId);
  doc.destroy();
}

export async function saveNamedVersion(boardId: string, label: string): Promise<number> {
  const doc = await getOrLoadDoc(boardId);
  const snapshot = Y.encodeStateAsUpdate(doc);
  const res = await pool.query(
    `INSERT INTO board_versions (board_id, label, snapshot_data)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [boardId, label, Buffer.from(snapshot)]
  );
  return Number(res.rows[0].id);
}

export async function restoreVersion(boardId: string, versionId: number, origin = 'version-restore'): Promise<void> {
  const res = await pool.query(
    `SELECT snapshot_data FROM board_versions WHERE id = $1 AND board_id = $2`,
    [versionId, boardId]
  );
  if (res.rows.length === 0) throw new Error('Version not found');

  const targetDoc = new Y.Doc();
  Y.applyUpdate(targetDoc, res.rows[0].snapshot_data);
  const targetObjects = targetDoc.getMap<Y.Map<any>>('objects');

  const liveDoc = await getOrLoadDoc(boardId);
  const liveObjects = liveDoc.getMap<Y.Map<any>>('objects');

  liveDoc.transact(() => {
    for (const key of Array.from(liveObjects.keys())) {
      if (!targetObjects.has(key)) liveObjects.delete(key);
    }
    targetObjects.forEach((srcMap, key) => {
      let dstMap = liveObjects.get(key);
      if (!dstMap) {
        dstMap = new Y.Map<any>();
        liveObjects.set(key, dstMap);
      }
      for (const field of Array.from(dstMap.keys())) {
        if (!srcMap.has(field)) dstMap.delete(field);
      }
      srcMap.forEach((val, field) => {
        dstMap!.set(field, val);
      });
    });
  }, origin);
}
