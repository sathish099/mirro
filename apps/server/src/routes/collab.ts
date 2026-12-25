import { Router } from 'express';
import crypto from 'crypto';
import { pool } from '../db';
import { saveNamedVersion, restoreVersion } from '../yjsStore';
import { requireAuth, requireUserAuth, requireRole, signBoardToken, signUserToken, type BoardRole } from '../middleware/auth';

export const collabRouter = Router();

const LEGACY_PASSWORD_SALT = process.env.AUTH_SALT || 'mirro-dev-salt';

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  if (storedHash.includes(':')) {
    const [salt, hex] = storedHash.split(':', 2);
    if (!salt || !hex) return false;
    const candidate = crypto.scryptSync(password, salt, 64);
    const stored = Buffer.from(hex, 'hex');
    return candidate.length === stored.length && crypto.timingSafeEqual(candidate, stored);
  }
  const candidate = crypto.scryptSync(password, LEGACY_PASSWORD_SALT, 64);
  const stored = Buffer.from(storedHash, 'hex');
  return candidate.length === stored.length && crypto.timingSafeEqual(candidate, stored);
}

async function ensureCollabTables(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS workspaces (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL,
      owner_id UUID REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    ALTER TABLE boards ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL;

    CREATE TABLE IF NOT EXISTS share_links (
      token TEXT PRIMARY KEY,
      board_id UUID REFERENCES boards(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('editor', 'commenter', 'viewer')),
      expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}

let tablesReady = false;
collabRouter.use(async (_req, _res, next) => {
  try {
    if (!tablesReady) {
      await ensureCollabTables();
      tablesReady = true;
    }
    next();
  } catch (err) {
    next(err);
  }
});

collabRouter.post('/auth/register', async (req, res) => {
  const { email, username, password } = req.body ?? {};
  if (!email || !username || !password || String(password).length < 6) {
    res.status(400).json({ error: 'email, username, and password (min 6 chars) are required' });
    return;
  }

  const userId = crypto.randomUUID();
  const normalizedEmail = String(email).trim().toLowerCase();
  const normalizedUsername = String(username).trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  const hash = hashPassword(String(password));

  try {
    await pool.query(
      `INSERT INTO users (id, email, username, password_hash) VALUES ($1, $2, $3, $4)`,
      [userId, normalizedEmail, normalizedUsername, hash]
    );
    const workspaceId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO workspaces (id, name, owner_id) VALUES ($1, $2, $3)`,
      [workspaceId, `${normalizedUsername}'s Workspace`, userId]
    );
    res.status(201).json({
      user: { id: userId, email: normalizedEmail, username: normalizedUsername },
      workspaceId,
      sessionToken: signUserToken(userId),
    });
  } catch {
    res.status(409).json({ error: 'Email or username already exists' });
  }
});

collabRouter.post('/auth/login', async (req, res) => {
  const { email, password } = req.body ?? {};
  if (!email || !password) {
    res.status(400).json({ error: 'email and password are required' });
    return;
  }

  const result = await pool.query(
    `SELECT id, email, username, password_hash FROM users WHERE email = $1`,
    [String(email).trim().toLowerCase()]
  );
  if (result.rows.length === 0) {
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }

  const user = result.rows[0];
  if (!verifyPassword(String(password), String(user.password_hash))) {
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }

  const wsRes = await pool.query(
    `SELECT id, name FROM workspaces WHERE owner_id = $1 ORDER BY created_at ASC`,
    [user.id]
  );

  res.json({
    user: { id: user.id, email: user.email, username: user.username },
    workspaces: wsRes.rows,
    sessionToken: signUserToken(String(user.id)),
  });
});

collabRouter.get('/workspaces', requireUserAuth, async (req, res) => {
  const userId = req.auth!.userId;

  const wsRes = await pool.query(
    `SELECT id, name, created_at FROM workspaces WHERE owner_id = $1 ORDER BY created_at DESC`,
    [userId]
  );
  const boardsRes = await pool.query(
    `SELECT b.id, b.title, b.workspace_id, bm.role
     FROM boards b
     LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = $1::uuid
     WHERE b.workspace_id IN (SELECT id FROM workspaces WHERE owner_id = $1::uuid)
        OR bm.user_id = $1::uuid
     ORDER BY b.created_at DESC`,
    [userId]
  );

  res.json({ workspaces: wsRes.rows, boards: boardsRes.rows });
});

collabRouter.post('/workspaces/:workspaceId/boards', requireUserAuth, async (req, res) => {
  const { title } = req.body ?? {};
  const ownerId = req.auth!.userId;
  if (!title || !String(title).trim()) {
    res.status(400).json({ error: 'title is required' });
    return;
  }

  const wsCheck = await pool.query(
    `SELECT owner_id FROM workspaces WHERE id = $1`,
    [req.params.workspaceId]
  );
  if (wsCheck.rows.length === 0 || String(wsCheck.rows[0].owner_id) !== ownerId) {
    res.status(403).json({ error: 'Forbidden for workspace' });
    return;
  }

  const boardId = crypto.randomUUID();
  await pool.query(
    `INSERT INTO boards (id, title, workspace_id) VALUES ($1, $2, $3)`,
    [boardId, String(title).trim(), req.params.workspaceId]
  );
  await pool.query(
    `INSERT INTO board_members (board_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [boardId, ownerId]
  );

  const token = signBoardToken({ userId: ownerId, boardId, role: 'owner' });
  res.status(201).json({ boardId, title: String(title).trim(), token });
});

collabRouter.post('/boards/:boardId/token', requireUserAuth, async (req, res) => {
  const userId = req.auth!.userId;
  const memberRes = await pool.query(
    `SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2`,
    [req.params.boardId, userId]
  );
  if (memberRes.rows.length === 0) {
    res.status(403).json({ error: 'Not a member of this board' });
    return;
  }
  const effectiveRole = memberRes.rows[0].role as BoardRole;
  const token = signBoardToken({ userId, boardId: req.params.boardId, role: effectiveRole });
  res.json({ token, role: effectiveRole });
});

collabRouter.post('/boards/:boardId/share-links', requireAuth, requireRole('owner'), async (req, res) => {
  const role = (req.body?.role || 'viewer') as 'editor' | 'commenter' | 'viewer';
  if (!['editor', 'commenter', 'viewer'].includes(role)) {
    res.status(400).json({ error: 'Invalid share role' });
    return;
  }

  const shareToken = crypto.randomBytes(18).toString('hex');
  await pool.query(
    `INSERT INTO share_links (token, board_id, role) VALUES ($1, $2, $3)`,
    [shareToken, req.params.boardId, role]
  );

  res.status(201).json({ shareToken, role });
});

collabRouter.post('/share-links/:shareToken/redeem', async (req, res) => {
  const userId = String(req.body?.userId || crypto.randomUUID());
  const linkRes = await pool.query(
    `SELECT board_id, role FROM share_links WHERE token = $1`,
    [req.params.shareToken]
  );
  if (linkRes.rows.length === 0) {
    res.status(404).json({ error: 'Share link not found' });
    return;
  }

  const { board_id: boardId, role } = linkRes.rows[0] as { board_id: string; role: BoardRole };
  await pool.query(
    `INSERT INTO board_members (board_id, user_id, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (board_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
    [boardId, userId, role]
  );

  const token = signBoardToken({ userId, boardId, role });
  res.json({ boardId, userId, role, token });
});

collabRouter.get('/boards/:boardId/comments', requireAuth, requireRole('owner', 'editor', 'commenter', 'viewer'), async (req, res) => {
  const rows = await pool.query(
    `SELECT c.id, c.board_id, c.object_id, c.author_id, u.username AS author_username, c.body, c.created_at
     FROM comments c
     LEFT JOIN users u ON u.id = c.author_id
     WHERE c.board_id = $1
     ORDER BY c.created_at DESC`,
    [req.params.boardId]
  );
  res.json({ comments: rows.rows });
});

collabRouter.post('/boards/:boardId/comments', requireAuth, requireRole('owner', 'editor', 'commenter'), async (req, res) => {
  const body = String(req.body?.body || '').trim();
  const objectId = req.body?.objectId ? String(req.body.objectId) : null;
  if (!body) {
    res.status(400).json({ error: 'Comment body is required' });
    return;
  }

  const commentId = crypto.randomUUID();
  const authorId = req.auth!.userId;

  await pool.query(
    `INSERT INTO comments (id, board_id, object_id, author_id, body) VALUES ($1, $2, $3, $4, $5)`,
    [commentId, req.params.boardId, objectId, authorId, body]
  );

  const mentions = Array.from(new Set(Array.from(body.matchAll(/@([a-z0-9_]+)/gi), (m) => m[1].toLowerCase())));
  if (mentions.length > 0) {
    const usersRes = await pool.query(
      `SELECT id FROM users WHERE LOWER(username) = ANY($1::text[])`,
      [mentions]
    );
    for (const row of usersRes.rows) {
      await pool.query(
        `INSERT INTO notifications (id, user_id, board_id, comment_id) VALUES ($1, $2, $3, $4)`,
        [crypto.randomUUID(), row.id, req.params.boardId, commentId]
      );
    }
  }

  res.status(201).json({ id: commentId, mentions });
});

collabRouter.get('/notifications', requireUserAuth, async (req, res) => {
  const userId = req.auth!.userId;
  const rows = await pool.query(
    `SELECT n.id, n.board_id, n.comment_id, n.read_at, c.body
     FROM notifications n
     LEFT JOIN comments c ON c.id = n.comment_id
     WHERE n.user_id = $1
     ORDER BY n.created_at DESC LIMIT 50`,
    [userId]
  );
  res.json({ notifications: rows.rows });
});

collabRouter.post('/notifications/:id/read', requireUserAuth, async (req, res) => {
  await pool.query(`UPDATE notifications SET read_at = NOW() WHERE id = $1 AND user_id = $2`, [req.params.id, req.auth!.userId]);
  res.json({ ok: true });
});

collabRouter.get('/boards/:boardId/versions', requireAuth, requireRole('owner', 'editor', 'commenter', 'viewer'), async (req, res) => {
  const rows = await pool.query(
    `SELECT id, label, created_at FROM board_versions WHERE board_id = $1 ORDER BY id DESC LIMIT 30`,
    [req.params.boardId]
  );
  res.json({ versions: rows.rows });
});

collabRouter.post('/boards/:boardId/versions', requireAuth, requireRole('owner', 'editor'), async (req, res) => {
  const label = String(req.body?.label || `Snapshot ${new Date().toISOString().slice(0, 16)}`).trim();
  const id = await saveNamedVersion(req.params.boardId, label);
  res.status(201).json({ id, label });
});

collabRouter.post('/boards/:boardId/versions/:versionId/restore', requireAuth, requireRole('owner', 'editor'), async (req, res) => {
  const versionId = Number(req.params.versionId);
  if (!Number.isFinite(versionId)) {
    res.status(400).json({ error: 'Invalid versionId' });
    return;
  }
  await restoreVersion(req.params.boardId, versionId, 'version-restore');
  res.json({ ok: true, restoredVersionId: versionId });
});