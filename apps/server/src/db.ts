import { Pool } from 'pg';

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://mirro:mirro@localhost:5432/mirro',
});

export async function initDb(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS boards (
      id UUID PRIMARY KEY,
      title TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS board_members (
      board_id UUID REFERENCES boards(id) ON DELETE CASCADE,
      user_id UUID NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'commenter', 'viewer')),
      PRIMARY KEY (board_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS board_updates (
      id BIGSERIAL PRIMARY KEY,
      board_id UUID REFERENCES boards(id) ON DELETE CASCADE,
      update_data BYTEA NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS board_snapshots (
      id BIGSERIAL PRIMARY KEY,
      board_id UUID REFERENCES boards(id) ON DELETE CASCADE,
      snapshot_data BYTEA NOT NULL,
      last_update_id BIGINT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS board_versions (
      id BIGSERIAL PRIMARY KEY,
      board_id UUID REFERENCES boards(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      snapshot_data BYTEA NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS comments (
      id UUID PRIMARY KEY,
      board_id UUID REFERENCES boards(id) ON DELETE CASCADE,
      object_id TEXT,
      author_id UUID NOT NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL,
      board_id UUID REFERENCES boards(id) ON DELETE CASCADE,
      comment_id UUID REFERENCES comments(id) ON DELETE CASCADE,
      read_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS ai_jobs (
      id TEXT PRIMARY KEY,
      board_id UUID REFERENCES boards(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('cluster', 'diagram', 'summary')),
      status TEXT NOT NULL DEFAULT 'queued',
      progress INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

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

    CREATE INDEX IF NOT EXISTS idx_board_updates_board_id ON board_updates(board_id, id);
    CREATE INDEX IF NOT EXISTS idx_board_snapshots_board_id ON board_snapshots(board_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_board_versions_board_id ON board_versions(board_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_comments_board_created ON comments(board_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC);
  `);
}
