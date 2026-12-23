#!/usr/bin/env bash
# The mothership proof: run scripts/e2e/mothership-e2e.mjs in a container on
# the stack network, against bifrost and strut, with the org volume mounted
# read-only. The stack must be up (bootstrap done).
#
#   scripts/mothership-e2e.sh            # COMPOSE_PROJECT_NAME defaults to stadeum
#
# Delegations are minted in the box's format, MOTHERSHIP_MINT from .env
# (docs/mothership-spec.md, "Baklava"): the gateway must take it.
#
# Section 6 calls Caddy as a machine outside the box would, at
# mothership.$HOST (HOST from .env).
#
# A real provider call is made only if bifrost holds an Anthropic key (set on
# stadeum's Models page). Otherwise a fake Anthropic upstream in the container
# is wired into bifrost for the run and removed afterwards.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/.env}"
PROJECT="${COMPOSE_PROJECT_NAME:-stadeum}"

val() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- || true; }
# One of the box's keys, else SHARED_API_TOKEN: the one key a box had before them.
key() { local v; v=$(val "$1"); [ -n "$v" ] || v=$(val SHARED_API_TOKEN); printf %s "$v"; }

exec docker run --rm \
  --network "${PROJECT}_default" \
  --network-alias fake-llm \
  -v "${PROJECT}_org:/org:ro" \
  -v "$ROOT/scripts/e2e:/e2e" \
  -v "$ROOT/ui/third_party:/ui/third_party:ro" \
  -w /e2e \
  -e STRUT_API_KEY="$(key STRUT_API_KEY)" \
  -e BIFROST_PROVISIONING_TOKEN="$(key BIFROST_PROVISIONING_TOKEN)" \
  -e BIFROST_ADMIN_PASS="$(val BIFROST_ADMIN_PASS)" \
  -e STADEUM_ENCRYPTION_KEY="$(val STADEUM_ENCRYPTION_KEY)" \
  -e HOST="$(val HOST)" \
  -e MOTHERSHIP_MINT="$(val MOTHERSHIP_MINT)" \
  -e E2E_MODEL="${E2E_MODEL:-}" \
  node:22.20.0-alpine \
  sh -c 'npm ci --no-audit --no-fund --loglevel=error >/dev/null && node mothership-e2e.mjs'
