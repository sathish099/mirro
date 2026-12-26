# Mirro

A realtime collaborative infinite whiteboard with an AI facilitator — built for retros, brainstorms, and system design sessions where many users edit concurrently without conflicts, offline edits merge cleanly, and async AI actions land as normal CRDT edits.

## Problem Statement Coverage (`M1–M6`)

| ID | Requirement | Implementation |
| --- | --- | --- |
| **M1** | Workspaces, auth, boards, RBAC (`owner`, `editor`, `commenter`, `viewer`), share links | JWT auth + server-side role enforcement on HTTP and WS upgrade (`apps/server/src/middleware/auth.ts`, `routes/collab.ts`). Expiring share links prevent role downgrades. |
| **M2** | Infinite canvas: pan/zoom, sticky/rect/ellipse/text/connector/frame, select/move/resize, per-user undo/redo | Nuxt 4 client-only canvas (`BoardCanvas.client.vue`) with `Y.UndoManager` scoped to `LOCAL_ORIGIN` (`useBoardYjs.ts`). |
| **M3** | Realtime collaboration, live cursors & names, offline merge | Single live `Y.Doc` per board synced over `/yjs/:boardId` WebSockets + Yjs awareness protocol + `y-indexeddb` offline persistence. |
| **M4** | Persistence, snapshot compaction, version history/restore, 2,000-object load `< 2s` | Append-only `board_updates` + compacted `board_snapshots` every 50 updates (`yjsStore.ts`), named `board_versions` with atomic restore, and viewport culling (`~1.0–1.6s` in Playwright). |
| **M5** | Comments, `@mentions`, notifications | Board- and object-pinned comments with `@mention` extraction and notifications (`routes/collab.ts`, `BoardCollaborationDrawer.vue`). |
| **M6** | Async AI facilitator (`cluster`, `diagram`, `summary`) | BullMQ queue (`mirro-ai`) processed by `apps/worker`; commits mutations in a single `doc.transact(..., 'ai-worker')` and broadcasts deltas via Redis pub/sub (`mirro:board-updates`). |

## Live Deployment

- **Web Client (Netlify):** https://mirro-sathish.netlify.app/
- **API + WebSocket + AI Worker (Render):** https://mirro-9hvo.onrender.com (`/health`)
- **Database / Redis:** Neon Postgres + Upstash Redis (`rediss://` TLS)

## Architecture

```mermaid
flowchart LR
  Web["apps/web (Nuxt 4 SPA)\nY.Doc + Awareness + y-indexeddb"] <-->|"WSS /yjs/:boardId\n+ HTTPS Bearer JWT"| Server["apps/server (Express + ws)\nSingle live Y.Doc per board"]
  Server <--> DB[("Neon Postgres\nupdates + snapshots + versions")]
  Server -->|"BullMQ enqueue"| Redis[("Upstash Redis (TLS)\nQueue + Pub/Sub")]
  Redis --> Worker["apps/worker (BullMQ)\ncluster | diagram | summary"]
  Worker -->|"persist delta"| DB
  Worker -->|"mirro:board-updates"| Redis
  Redis -->|"apply live delta"| Server
```

| Workspace | Stack | Role |
| --- | --- | --- |
| `apps/server` | Express, `ws`, Yjs, Postgres, Redis/BullMQ | REST API, JWT/RBAC, live `Y.Doc` rooms & `/yjs/:boardId` WS sync |
| `apps/worker` | BullMQ, Yjs, Postgres, Redis | Async AI jobs (`cluster`, `diagram`, `summary`) broadcast via Redis pub/sub |
| `apps/web` | Nuxt 4, Vue 3, Tailwind CSS, Yjs, `y-indexeddb` | Client-only collaborative canvas & collaboration drawer (light/dark theme) |

## Eval Test Hooks (`ENABLE_EVAL_HOOKS=true`)

All eval endpoints route through the live `getOrLoadDoc(boardId)` CRDT so browsers see REST changes immediately:

- `POST /api/eval/session` → creates a board with 4 roles and returns `{ board_id, owner_token, editor_token, commenter_token, viewer_token }`
- `GET /api/boards/:boardId/objects` → returns `{ objects: [{ id, type, x, y, w, h, text, ... }] }`
- `POST /api/boards/:boardId/objects` → creates an object (`sticky | rect | ellipse | text | connector | frame`), returns `{ id }` (`403` for `viewer`/`commenter`)
- `PATCH /api/boards/:boardId/objects/:id` → validates and updates fields on the live `Y.Doc` (`403` for `viewer`/`commenter`)

Send `Authorization: Bearer <token>` on all `/api/boards/:boardId/objects*` calls.

## Walkthrough Key Points

- **Conflict resolution:** Every board object is a nested `Y.Map` inside the shared `objects` `Y.Map`. Yjs applies deterministic CRDT merge (last-writer-wins per field with logical clocks), so concurrent edits to different fields merge cleanly and offline edits sync on reconnect.
- **Snapshots & incremental updates:** Every `Y.Doc` update is persisted sequentially per board in `board_updates`. Every 50 updates, a compacted full state is written to `board_snapshots` with `last_update_id`. On load, the server applies the latest snapshot plus only updates where `id > last_update_id`.
- **Atomic AI edits:** `apps/worker` applies `cluster`, `diagram`, or `summary` inside a single `doc.transact(..., 'ai-worker')`, persists the delta, and publishes it over Redis pub/sub so the server applies it to the live room without double-persisting.

## Quick Start

```bash
# 1. Environment
cp .env.example .env

# 2. Local Postgres & Redis
bun run infra:up

# 3. Install dependencies
bun install

# 4. Run services (separate terminals)
ENABLE_EVAL_HOOKS=true bun run dev:server
bun run dev:worker
bun run dev:web
```

## Verification

```bash
# Typecheck & build
bunx --cwd apps/server tsc --noEmit
bunx --cwd apps/worker tsc --noEmit
bun run --cwd apps/server build
bun run --cwd apps/worker build
bun run --cwd apps/web build

# Eval hook + RBAC 403 smoke test
MIRRO_API_URL=http://localhost:4000 bun run scripts/seed-eval-check.mjs

# Playwright E2E gates (6 concurrent browsers + 2,000-object hydration < 2s)
MIRRO_API_URL=http://localhost:4000 MIRRO_WEB_URL=http://localhost:3000 \
  bunx playwright test mirro-gates.spec.ts --workers=1
```

## Security Notes

- Set a strong `JWT_SECRET` in production (server fails fast if unset or default).
- Set `ENABLE_EVAL_HOOKS=true` only when running evaluation or smoke tests.
- Never commit `.env` files or API keys.

## License

MIT

## Test Logins & Eval Session

- **Quickest way (no signup):** Call `POST https://mirro-9hvo.onrender.com/api/eval/session` (enabled via `ENABLE_EVAL_HOOKS=true`) to receive a fresh board and 4 role tokens (`owner_token`, `editor_token`, `commenter_token`, `viewer_token`).
- **UI signup:** Visit https://mirro-sathish.netlify.app/, switch to **Register**, and create any synthetic account to get a workspace, board creation, and share-link permissions.

## Feature Status

| Area | Status | Notes |
| --- | --- | --- |
| **M1** Workspaces, Auth, RBAC, Share links | Done | Server-enforced JWT + role checks, expiring share links, no role downgrade |
| **M2** Canvas (6 types, pan/zoom, move/resize, undo/redo) | Done | Light/dark theme, placeholders + auto-focus, `Ctrl+D`, `V/N/R/O/T/C/F`, typography controls |
| **M3** Realtime CRDT & Presence | Done | Yjs `/yjs/:boardId`, live cursors, offline merge via `y-indexeddb` (6-browser Playwright gate passed) |
| **M4** Persistence, Compaction & History | Done | Append-only `board_updates` + snapshot every 50 updates, named restore, 2,000 objects `< 2s` |
| **M5** Comments, `@mentions`, Notifications | Done | Object-pinned comments, mention notifications, drawer panel |
| **M6** Async AI Facilitator | Done | `cluster`, `diagram`, `summary` via BullMQ + Redis Pub/Sub + deterministic fallback + Undo AI |
| **G1/G2** Smooth 2,000-obj pan / Export | Partial | Smooth culling & pan done; PNG/SVG/PDF export not implemented |
| **Bonus** Multi-instance WS scaling | Partial | Redis Pub/Sub used for AI deltas; normal WS edits are single-node |

See [ARCHITECTURE.md](ARCHITECTURE.md) for the system diagram, data model, and design trade-offs.

## AI Usage Log

- Used **Antigravity** (AI coding assistant) for:
  - Diagnosing and fixing `Commenter-5` WS `SyncStep2` `4003` disconnect loop and reconnect storm
  - Running UI/UX, Backend, and QA audits (tracking and resolving 24 GitHub issues `#2`–`#14`, `#18`–`#28`)
  - Fixing Bun/ioredis version conflict, Express 4 malformed-UUID hang, `sessionToken` auth coupling, deploy configs (`render.yaml`, `netlify.toml`, `vercel.json`), and Playwright E2E gate checks
  - Implementing light/dark theme unification, typography controls, placeholders, AI Facilitator UI + Undo AI, top-right Share button, and JWT-derived UI role gating
  - Setting up Neon Postgres and Upstash Redis integration configs and writing `README.md` / `ARCHITECTURE.md`
