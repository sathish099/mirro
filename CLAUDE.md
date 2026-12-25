# CLAUDE.md

Read `AGENTS.md` and `MIRRO_MASTER_PROMPT.md` first.

- Enforce Bun stable (`bun --version`, `bun upgrade --stable` if needed) before installing dependencies or running scripts.
- Add a Hard Stop if an agent attempts to switch to `--canary` or delete `bun.lock` to bypass lockfile checks.

## Workflow
- Work one task at a time; make small, reviewable commits with clear messages.
- Inspect existing files in `apps/server`, `apps/worker`, and `apps/web` before editing.
- Prefer deterministic layout/validation code around LLM outputs (JSON schema checks, bounds/ID clamping, fallback handling).

## Hard Stops (Ask Before Proceeding)
- Changing the exact eval hook paths, response shapes, or `ENABLE_EVAL_HOOKS` gating.
- Dropping/altering `board_snapshots` or `board_updates` in a way that breaks restore or 2,000-object load `< 2s`.
- Adding external dependencies that break Docker Compose or free-tier deployments.
