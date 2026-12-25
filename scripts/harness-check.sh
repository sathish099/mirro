#!/usr/bin/env bash
set -euo pipefail

echo "[0/4] Enforcing Bun stable runtime..."
BUN_VERSION="$(bun --version)"
echo "Using Bun: ${BUN_VERSION}"
if [[ "${BUN_VERSION}" == *"canary"* ]]; then
  echo "ERROR: Bun canary detected. Run 'bun upgrade --stable' before continuing." >&2
  exit 1
fi

echo "[1/4] Typechecking server & worker..."
bunx --cwd apps/server tsc --noEmit
bunx --cwd apps/worker tsc --noEmit

echo "[2/4] Typechecking Nuxt 4 web app..."
bunx --cwd apps/web nuxi typecheck

echo "[3/4] Building workspaces..."
bun run --cwd apps/server build
bun run --cwd apps/worker build
bun run --cwd apps/web build

if [[ "${RUN_LIVE_SMOKE:-false}" == "true" ]]; then
  echo "[4/4] Running eval hook + RBAC contract smoke..."
  bun run scripts/seed-eval-check.mjs
fi
