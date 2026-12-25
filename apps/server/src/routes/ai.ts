import { Router } from 'express';
import crypto from 'crypto';
import { Queue } from 'bullmq';
import { pool } from '../db';
import { createRedisClient } from '../redisConfig';
import { requireAuth, requireRole } from '../middleware/auth';

export const aiRouter = Router();

const connection = createRedisClient();
connection.on('error', (err) => {
  console.error('[redis-queue] error:', err.message);
});
const aiQueue = new Queue('mirro-ai', { connection });

aiRouter.post('/boards/:boardId/ai-jobs', requireAuth, requireRole('owner', 'editor'), async (req, res) => {
  const type = req.body?.type as 'cluster' | 'diagram' | 'summary';
  const prompt = req.body?.prompt ? String(req.body.prompt) : undefined;
  if (!['cluster', 'diagram', 'summary'].includes(type)) {
    res.status(400).json({ error: 'type must be cluster, diagram, or summary' });
    return;
  }

  const jobId = crypto.randomUUID();
  await pool.query(
    `INSERT INTO ai_jobs (id, board_id, type, status, progress) VALUES ($1, $2, $3, 'queued', 0)`,
    [jobId, req.params.boardId, type]
  );

  await aiQueue.add(
    type,
    { jobId, boardId: req.params.boardId, type, prompt },
    {
      jobId,
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    }
  );
  res.status(202).json({ jobId, status: 'queued', progress: 0 });
});

aiRouter.get('/boards/:boardId/ai-jobs/:jobId', requireAuth, requireRole('owner', 'editor', 'commenter', 'viewer'), async (req, res) => {
  const result = await pool.query(
    `SELECT id, board_id, type, status, progress, created_at FROM ai_jobs WHERE id = $1 AND board_id = $2`,
    [req.params.jobId, req.params.boardId]
  );
  if (result.rows.length === 0) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }
  res.json({ job: result.rows[0] });
});