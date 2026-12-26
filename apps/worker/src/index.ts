import crypto from 'crypto';
import { Worker, type Job } from 'bullmq';
import IORedis from 'ioredis';
import { Pool } from 'pg';
import * as Y from 'yjs';

export type AiJobType = 'cluster' | 'diagram' | 'summary';

export interface AiJobPayload {
  jobId: string;
  boardId: string;
  type: AiJobType;
  prompt?: string;
}

interface BoardNode {
  id: string;
  type: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
}

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://mirro:mirro@localhost:5432/mirro';
const LLM_API_KEY = process.env.LLM_API_KEY || '';
const LLM_MODEL = process.env.LLM_MODEL || 'gemini-2.5-flash';
const AI_UPDATE_CHANNEL = 'mirro:board-updates';

function createRedisClient(url = REDIS_URL): IORedis {
  const isTls = url.startsWith('rediss://');
  const client = new IORedis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    ...(isTls ? { tls: {} } : {}),
  });
  client.on('error', (err) => {
    console.error('[worker-redis] error:', err.message);
  });
  return client;
}

const connection = createRedisClient();
const publisher = createRedisClient();
const pool = new Pool({ connectionString: DATABASE_URL });

async function setJobProgress(jobId: string, status: string, progress: number): Promise<void> {
  await pool.query(
    `UPDATE ai_jobs SET status = $2, progress = $3 WHERE id = $1`,
    [jobId, status, Math.max(0, Math.min(100, Math.round(progress)))]
  );
}

async function loadBoardDoc(boardId: string): Promise<{ doc: Y.Doc; lastUpdateId: number }> {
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

  return { doc, lastUpdateId };
}

function extractNodes(doc: Y.Doc): BoardNode[] {
  const objectsMap = doc.getMap<Y.Map<any>>('objects');
  const nodes: BoardNode[] = [];
  objectsMap.forEach((entry, id) => {
    nodes.push({
      id,
      type: String(entry.get('type') || 'sticky'),
      x: Number(entry.get('x') ?? 0),
      y: Number(entry.get('y') ?? 0),
      w: Number(entry.get('w') ?? 160),
      h: Number(entry.get('h') ?? 110),
      text: String(entry.get('text') ?? ''),
    });
  });
  return nodes;
}

async function tryLlmPlan(type: AiJobType, nodes: BoardNode[], prompt?: string): Promise<string | null> {
  if (!LLM_API_KEY) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(LLM_MODEL)}:generateContent?key=${encodeURIComponent(LLM_API_KEY)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: `Task: ${type}. Prompt: ${prompt || 'Organize board'}. Nodes: ${JSON.stringify(nodes.slice(0, 40))}. Return a concise 1-sentence summary.`,
              },
            ],
          },
        ],
      }),
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as any;
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    return typeof text === 'string' && text.trim() ? text.trim() : null;
  } catch {
    return null;
  }
}

function applyDeterministicPlan(doc: Y.Doc, type: AiJobType, nodes: BoardNode[], llmNote: string | null): void {
  const objectsMap = doc.getMap<Y.Map<any>>('objects');
  const maxX = nodes.reduce((acc, n) => Math.max(acc, n.x + n.w), 0);
  const baseX = maxX + 120;
  const baseY = 80;

  doc.transact(() => {
    if (type === 'cluster') {
      const buckets = new Map<string, BoardNode[]>();
      for (const node of nodes.filter((n) => n.type !== 'connector' && n.type !== 'frame')) {
        const key = (node.text.trim().split(/\s+/)[0] || node.type).toLowerCase();
        const list = buckets.get(key) ?? [];
        list.push(node);
        buckets.set(key, list);
      }
      const groups = Array.from(buckets.entries()).slice(0, 4);
      groups.forEach(([label, members], idx) => {
        const frameId = `ai-cluster-${idx}-${crypto.randomUUID().slice(0, 8)}`;
        const frameMap = new Y.Map<any>();
        frameMap.set('type', 'frame');
        frameMap.set('x', baseX + idx * 320);
        frameMap.set('y', baseY);
        frameMap.set('w', 280);
        frameMap.set('h', Math.max(180, members.length * 76 + 60));
        frameMap.set('text', `Cluster: ${label} (${members.length})`);
        frameMap.set('fill', 'rgba(224, 231, 255, 0.5)');
        objectsMap.set(frameId, frameMap);
      });
    } else if (type === 'diagram') {
      const steps = ['Input', 'CRDT Sync', 'Persist', 'Render'];
      const ids: string[] = [];
      steps.forEach((label, i) => {
        const id = `ai-node-${i}-${crypto.randomUUID().slice(0, 8)}`;
        ids.push(id);
        const m = new Y.Map<any>();
        m.set('type', i === 0 || i === steps.length - 1 ? 'ellipse' : 'rect');
        m.set('x', baseX + i * 220);
        m.set('y', baseY + 60);
        m.set('w', 150);
        m.set('h', 84);
        m.set('text', label);
        m.set('fill', i === 0 || i === steps.length - 1 ? '#dcfce7' : '#dbeafe');
        objectsMap.set(id, m);
      });
      for (let i = 0; i < ids.length - 1; i++) {
        const connId = `ai-edge-${i}-${crypto.randomUUID().slice(0, 8)}`;
        const c = new Y.Map<any>();
        c.set('type', 'connector');
        c.set('x', baseX + i * 220 + 75);
        c.set('y', baseY + 102);
        c.set('w', 145);
        c.set('h', 1);
        c.set('text', '');
        c.set('fromId', ids[i]);
        c.set('toId', ids[i + 1]);
        objectsMap.set(connId, c);
      }
    } else {
      const summaryId = `ai-summary-${crypto.randomUUID().slice(0, 8)}`;
      const m = new Y.Map<any>();
      m.set('type', 'sticky');
      m.set('x', baseX);
      m.set('y', baseY);
      m.set('w', 300);
      m.set('h', 180);
      m.set(
        'text',
        llmNote || `Summary: ${nodes.length} board items analyzed deterministically.`
      );
      m.set('fill', '#fef08a');
      objectsMap.set(summaryId, m);
    }
  }, 'ai-worker');
}

const worker = new Worker<AiJobPayload>(
  'mirro-ai',
  async (job: Job<AiJobPayload>) => {
    const { jobId, boardId, type, prompt } = job.data;

    await setJobProgress(jobId, 'running', 15);
    await job.updateProgress(15);

    const { doc } = await loadBoardDoc(boardId);
    const nodes = extractNodes(doc);

    await setJobProgress(jobId, 'running', 45);
    await job.updateProgress(45);

    const llmNote = await tryLlmPlan(type, nodes, prompt);
    const beforeVector = Y.encodeStateVector(doc);
    applyDeterministicPlan(doc, type, nodes, llmNote);
    const delta = Y.encodeStateAsUpdate(doc, beforeVector);

    await setJobProgress(jobId, 'running', 80);
    await job.updateProgress(80);

    if (delta.byteLength > 0) {
      await pool.query(
        `INSERT INTO board_updates (board_id, update_data) VALUES ($1, $2)`,
        [boardId, Buffer.from(delta)]
      );
      await publisher.publish(
        AI_UPDATE_CHANNEL,
        JSON.stringify({ boardId, update: Buffer.from(delta).toString('base64') })
      );
    }

    await setJobProgress(jobId, 'completed', 100);
    await job.updateProgress(100);

    return { jobId, boardId, type, usedFallback: !llmNote };
  },
  { connection, concurrency: 2 }
);

worker.on('failed', async (job, err) => {
  if (job?.data?.jobId) {
    await setJobProgress(job.data.jobId, 'failed', 100).catch(() => {});
  }
  console.error('AI worker failed:', err);
});

console.log('Mirro BullMQ AI worker listening on queue "mirro-ai"');