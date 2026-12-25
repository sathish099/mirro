# AGENTS.md — Mirro Coding Agent Rules

## Runtime & Package Manager (Bun Stable)
- Use **Bun stable** (`bun`, `bun install`, `bun test`, `bun run`, `bunx`) as the default JS/TS runtime and package manager across `apps/server`, `apps/worker`, and `apps/web`.
- Never use canary builds (`--canary` is forbidden). If an environment is on canary, switch back with `bun upgrade --stable` and verify `bun --version` (v1.5.0+ stable).
- Prefer `bun.lock` / workspace commands; only fall back to Node/npm when a specific library or Nuxt/Playwright CLI strictly requires it, and document why.

## Scope & Integrity
- Build ONLY what serves the India AI Open Round 2 **Mirro** spec (`M1–M6`, exact eval hooks, live CRDT sync, persistence/compaction, AI worker).
- Never invent endpoints, env flags, DB columns, or mock/placeholder pass-throughs for auth, RBAC, or eval hooks.
- Never commit secrets, `.env` files, JWT signing keys, or API keys.

## CRDT & State Boundaries
- Single live `Y.Doc` per board (`objects` map of nested `Y.Map` entries).
- All REST eval hooks (`POST /api/eval/session`, `GET/POST/PATCH /api/boards/:boardId/objects`) MUST read/write through `getOrLoadDoc(boardId)`—never bypass the CRDT with direct SQL object writes.
- Every AI worker mutation (`cluster`, `diagram`, `summary`) MUST commit inside one `ydoc.transact(..., origin)` call so peers receive it live and undo stays atomic.

## Auth & RBAC
- Enforce JWT verification and role checks (`owner`, `editor`, `commenter`, `viewer`) server-side on both HTTP and WebSocket upgrades.
- `viewer` and `commenter` MUST receive `403` on object `POST`/`PATCH`/`DELETE` and cannot apply CRDT sync updates over WebSocket.

## Nuxt 4 / SSR Safety
- Never import `y-websocket`, `y-indexeddb`, `window`, or `document` into SSR or server routes.
- Keep canvas and Yjs bindings strictly in `.client.vue` components under `<ClientOnly>`.

## Verification Before Finishing
- Run TypeScript typecheck/build on touched workspaces.
- Re-run RBAC `403` checks, eval hook round-trips, and Playwright concurrency/load tests after changing sync, auth, or persistence code.
- Keep diffs scoped to the active task; explain any remaining risks or skipped checks explicitly.
