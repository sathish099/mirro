# MIRRO_MASTER_PROMPT.md

Build **Mirro** — a realtime collaborative whiteboard with an async AI facilitator — for the India AI Open Round 2 (Full Stack Developer · Scale) solo track. Ship fast with clean architecture, working live deployment, and zero placeholders.

## Actual Requirement Summary
- **Multi-service architecture:** Nuxt 4 web client (`apps/web`), Node/Express + `ws` API & CRDT sync server (`apps/server`), BullMQ + Redis async AI worker (`apps/worker`), PostgreSQL + Redis storage.
- **Exact env-flagged eval hooks (`ENABLE_EVAL_HOOKS=true`, `Authorization: Bearer <token>`, backed by the live `Y.Doc`):**
  - `POST /api/eval/session` -> returns `{"board_id","owner_token","editor_token","commenter_token","viewer_token"}`.
  - `GET /api/boards/{board_id}/objects` -> returns `{"objects":[{"id","type","x","y","w","h","text",...}]}`.
  - `POST /api/boards/{board_id}/objects` -> accepts `{"type":"sticky|rect|ellipse|text|connector|frame","x","y","w","h","text"}`, returns `{"id"}`.
  - `PATCH /api/boards/{board_id}/objects/{id}` -> updates fields.
- **Mandatory scope (M1–M6):**
  - **M1:** Auth, workspaces, boards, share links, server-enforced `owner`/`editor`/`commenter`/`viewer` roles (`403` on unauthorized writes).
  - **M2:** Infinite pan/zoom; `sticky`, `rect`, `ellipse`, `text`, `connector`, `frame`; select, move, resize; per-user `Y.UndoManager`.
  - **M3:** Yjs CRDT sync, live cursors + names, 10+ concurrent editors, offline edits via `y-indexeddb` merging on reconnect.
  - **M4:** Snapshot compaction (`board_snapshots` + `board_updates`), version history & restore, 2,000-object load `< 2s`.
  - **M5:** Threaded comments, `@mentions` on objects, notifications.
  - **M6:** Async AI facilitator with progress for (a) cluster selected stickies into labelled themes, (b) text-to-diagram as editable shapes + connectors, (c) board summary + action items — committed in one `Y.Doc` transaction so it syncs live and stays undoable.
- **Submission & walkthrough:** Fresh public GitHub repo created after brief unlock, live URL kept active, 3-line summary, and 15–20 min AI walkthrough (CRDT conflicts, snapshot compaction, atomic AI undo).

## In / Out Brief
- **IN:** Nuxt 4 `<ClientOnly>` canvas, Yjs `Y.Map<Y.Map<any>>` objects, Postgres snapshot/delta compaction, JWT RBAC, exact eval hooks, BullMQ AI jobs with deterministic layout, Playwright 6-browser + 2,000-object verification.
- **OUT:** Teams/multi-author prior commits, SSR canvas/CRDT imports, REST routes bypassing `Y.Doc`, unverified AI edits outside CRDT transactions, speculative rewrites before M1–M6 pass.
