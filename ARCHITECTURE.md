# Mirro Architecture

## System Diagram

```mermaid
flowchart LR
  subgraph Client["Web Client (Netlify · Nuxt 4 SPA)"]
    UI["BoardCanvas.client.vue\n+ BoardCollaborationDrawer.vue"]
    YClient["Y.Doc + Awareness + y-indexeddb"]
    UI <--> YClient
  end

  subgraph Backend["API & Realtime Server (Render · Bun)"]
    API["Express REST API\n(JWT + RBAC + Eval Hooks)"]
    WS["WebSocket /yjs/:boardId\n(Single Live Y.Doc per Board)"]
    Store["yjsStore.ts\n(Serialized Write Queue + Compaction)"]
    API <--> Store
    WS <--> Store
  end

  subgraph Worker["Async AI Worker (Render · BullMQ)"]
    Jobs["cluster | diagram | summary\n(Gemini + deterministic fallback)"]
  end

  DB[("Neon Postgres")]
  Redis[("Upstash Redis (TLS)")]

  YClient <-->|"WSS binary CRDT sync"| WS
  UI <-->|"HTTPS Bearer JWT"| API
  Store <--> DB
  API -->|"enqueue job"| Redis
  Redis --> Jobs
  Jobs -->|"persist delta"| DB
  Jobs -->|"publish mirro:board-updates"| Redis
  Redis -->|"apply live delta"| WS
```

## Data Model (PostgreSQL)

| Table | Purpose | Key Columns / Indexes |
| --- | --- | --- |
| `users` | Accounts (per-user random scrypt salt `salt:hash`) | `id`, `email` (UNIQUE), `username` (UNIQUE), `password_hash` |
| `workspaces` | User workspaces | `id`, `name`, `owner_id` (FK `users`) |
| `boards` | Whiteboard metadata | `id`, `title`, `workspace_id` (FK `workspaces`) |
| `board_members` | Role assignments (`owner`, `editor`, `commenter`, `viewer`) | PK `(board_id, user_id)`, `role` CHECK |
| `share_links` | Expiring role-scoped invite tokens | `token` PK, `board_id`, `role`, `expires_at` |
| `board_updates` | Append-only binary Yjs deltas | `id` BIGSERIAL, `board_id`, `update_data` BYTEA, idx `(board_id, id)` |
| `board_snapshots` | Compacted Yjs state every 50 updates | `id` BIGSERIAL, `board_id`, `snapshot_data` BYTEA, `last_update_id`, idx `(board_id, id DESC)` |
| `board_versions` | Named point-in-time snapshots for restore | `id`, `board_id`, `label`, `snapshot_data` BYTEA, idx `(board_id, id DESC)` |
| `comments` | Board & object-pinned comments | `id`, `board_id`, `object_id`, `author_id`, `body`, idx `(board_id, created_at DESC)` |
| `notifications` | `@mention` notifications | `id`, `user_id`, `board_id`, `comment_id`, `read_at`, idx `(user_id, created_at DESC)` |
| `ai_jobs` | Async AI job progress tracking | `id`, `board_id`, `type`, `status`, `progress` |

## Key Design Decisions & Trade-Offs

- **Single live `Y.Doc` per board (Yjs CRDT):** Every board object is a nested `Y.Map` inside `objects`. Concurrent edits to different fields merge automatically; same-field conflicts converge deterministically via Yjs logical clocks.
- **Persistence & compaction:** Updates are serialized per board into `board_updates` and compacted into `board_snapshots` every 50 updates. Hydration applies the latest snapshot + tail updates (`id > last_update_id`), keeping 2,000-object loads under 2 seconds.
- **Memory management:** Empty WS rooms evict their `Y.Doc` after a 60s grace period (`evictDoc`) after flushing pending DB writes.
- **Auth & RBAC boundary:** Server cryptographically verifies JWTs on every HTTP route and WebSocket upgrade, blocking `viewer`/`commenter` on `POST`/`PATCH` and WS `messageYjsUpdate` (`4003`). `SyncStep2` is allowed through handshake without applying client-authored mutations. Client UI decodes JWT claims solely for display and fails closed to `viewer`.
- **Async AI & atomic undo:** `apps/worker` commits `cluster`/`diagram`/`summary` in one `doc.transact(..., 'ai-worker')`, persists the delta, and broadcasts via Redis Pub/Sub (`mirro:board-updates`) without double-persisting. Clients track `ai-*` batches for one-click atomic undo (`undoAiEdit()`).
- **Single-node WS trade-off:** Room state currently lives in one Render process (free tier runs `server` + `worker` together). Multi-replica scaling would extend the existing Redis Pub/Sub channel to normal WS edits and awareness frames.
- **Rate limiting / cache trade-off:** Upstash Redis is provisioned for BullMQ + Pub/Sub; `@upstash/redis` (`lib/redis.ts`) is wired for optional REST-based caching/rate limiting.
