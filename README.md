# Mirro

Real-time collaborative infinite whiteboard with CRDT sync (Yjs), role-based access control (`owner`, `editor`, `commenter`, `viewer`), Postgres snapshot persistence, and a BullMQ AI worker.

## Architecture

| Workspace | Stack | Role |
| --- | --- | --- |
| `apps/server` | Express, `ws`, Yjs, Postgres, Redis/BullMQ | REST API, JWT/RBAC, live `Y.Doc` rooms & `/yjs/:boardId` WS sync |
| `apps/worker` | BullMQ, Yjs, Postgres, Redis | Async AI jobs (`cluster`, `diagram`, `summary`) broadcast via Redis pub/sub |
| `apps/web` | Nuxt 4, Vue 3, Tailwind CSS, Yjs, `y-indexeddb` | Client-only collaborative canvas & collaboration drawer |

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
