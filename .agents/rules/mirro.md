---
trigger: always_on
---

# Mirro Agent Guardrails
- Always use Bun stable for installs, scripts, and tests; never use Bun canary builds.
- State `bun --version` in task completion notes when running commands.
- Treat `MIRRO_MASTER_PROMPT.md` as the source of truth for routes, roles, and CRDT invariants.
- Keep eval hooks env-gated (`ENABLE_EVAL_HOOKS=true`) and wired to the live `Y.Doc`.
- Separate transient retryable errors (network/LLM timeouts/rate limits) from auth/validation failures (`401`/`403`/`400`).
- Do not mark a task complete without stating exact commands run and whether they passed or failed.
