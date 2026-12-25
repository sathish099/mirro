import { Router } from 'express';
import crypto from 'crypto';
import * as Y from 'yjs';
import { pool } from '../db';
import { getOrLoadDoc } from '../yjsStore';
import { requireAuth, requireRole, signBoardToken } from '../middleware/auth';

export const evalRouter = Router();

evalRouter.use((req, res, next) => {
  if (process.env.ENABLE_EVAL_HOOKS !== 'true') {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  next();
});

evalRouter.post('/eval/session', async (_req, res) => {
  const boardId = crypto.randomUUID();
  const users = {
    owner: crypto.randomUUID(),
    editor: crypto.randomUUID(),
    commenter: crypto.randomUUID(),
    viewer: crypto.randomUUID(),
  };

  await pool.query(`INSERT INTO boards (id, title) VALUES ($1, $2)`, [boardId, `Eval Board ${boardId.slice(0, 8)}`]);

  for (const [role, userId] of Object.entries(users)) {
    await pool.query(
      `INSERT INTO board_members (board_id, user_id, role) VALUES ($1, $2, $3)`,
      [boardId, userId, role]
    );
  }

  await getOrLoadDoc(boardId);

  res.status(201).json({
    board_id: boardId,
    owner_token: signBoardToken({ userId: users.owner, boardId, role: 'owner' }),
    editor_token: signBoardToken({ userId: users.editor, boardId, role: 'editor' }),
    commenter_token: signBoardToken({ userId: users.commenter, boardId, role: 'commenter' }),
    viewer_token: signBoardToken({ userId: users.viewer, boardId, role: 'viewer' }),
  });
});

evalRouter.get('/boards/:boardId/objects', requireAuth, requireRole('owner', 'editor', 'commenter', 'viewer'), async (req, res) => {
  const doc = await getOrLoadDoc(req.params.boardId);
  const objectsMap = doc.getMap<Y.Map<any>>('objects');
  const objects: Record<string, any>[] = [];

  objectsMap.forEach((entry, id) => {
    const item: Record<string, any> = { id };
    entry.forEach((val, key) => {
      item[key] = val;
    });
    objects.push(item);
  });

  res.json({ objects });
});

evalRouter.post('/boards/:boardId/objects', requireAuth, requireRole('owner', 'editor'), async (req, res) => {
  const { type, x, y, w, h, text = '' } = req.body ?? {};
  const allowedTypes = new Set(['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame']);
  if (!allowedTypes.has(type) || typeof x !== 'number' || typeof y !== 'number' || typeof w !== 'number' || typeof h !== 'number') {
    res.status(400).json({ error: 'Invalid object payload' });
    return;
  }

  const id = crypto.randomUUID();
  const doc = await getOrLoadDoc(req.params.boardId);
  const objectsMap = doc.getMap<Y.Map<any>>('objects');

  doc.transact(() => {
    const objMap = new Y.Map<any>();
    objMap.set('type', type);
    objMap.set('x', x);
    objMap.set('y', y);
    objMap.set('w', w);
    objMap.set('h', h);
    objMap.set('text', String(text));
    objectsMap.set(id, objMap);
  }, 'eval-api');

  res.status(201).json({ id });
});

evalRouter.patch('/boards/:boardId/objects/:id', requireAuth, requireRole('owner', 'editor'), async (req, res) => {
  const doc = await getOrLoadDoc(req.params.boardId);
  const objectsMap = doc.getMap<Y.Map<any>>('objects');
  const existing = objectsMap.get(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Object not found' });
    return;
  }

  const allowedTypes = new Set(['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame']);
  const numericFields = ['x', 'y', 'w', 'h'] as const;
  const body = req.body ?? {};
  if ('type' in body && !allowedTypes.has(body.type)) {
    res.status(400).json({ error: 'Invalid object type' });
    return;
  }
  for (const field of numericFields) {
    if (field in body && (typeof body[field] !== 'number' || !Number.isFinite(body[field]))) {
      res.status(400).json({ error: `Field ${field} must be a finite number` });
      return;
    }
  }

  const allowedFields = ['type', 'x', 'y', 'w', 'h', 'text'] as const;
  doc.transact(() => {
    for (const field of allowedFields) {
      if (field in body) {
        existing.set(field, field === 'text' ? String(body[field]) : body[field]);
      }
    }
  }, 'eval-api');

  res.json({ id: req.params.id, updated: true });
});
