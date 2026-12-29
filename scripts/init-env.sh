#!/usr/bin/env bash
# Create .env from .env.example and fill the generated secrets.
# Never overwrites a value that is already set; safe to re-run.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${1:-$ROOT/.env}"

if [ ! -f "$ENV_FILE" ]; then
  cp "$ROOT/.env.example" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo "created $ENV_FILE"
fi

current() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- || true; }

set_if_empty() {
  local key="$1" value="$2"
  if [ -n "$(current "$key")" ]; then
    echo "kept      $key"
  elif grep -qE "^$key=" "$ENV_FILE"; then
    # Rewrite in place without sed -i (portable across BSD/GNU).
    awk -v k="$key" -v v="$value" 'BEGIN{FS=OFS="="} $1==k && !done {print k "=" v; done=1; next} {print}' \
      "$ENV_FILE" > "$ENV_FILE.tmp" && mv "$ENV_FILE.tmp" "$ENV_FILE"
    echo "generated $key"
  else
    printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
    echo "generated $key"
  fi
}

# ensure KEY VALUE: add KEY with VALUE when .env has no line for it, so a box
# made before a setting existed gets it. Never touches a line that is there.
ensure() {
  grep -qE "^$1=" "$ENV_FILE" || printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"
}

set_if_empty NEO4J_PASSWORD "$(openssl rand -hex 16)"
set_if_empty BIFROST_ADMIN_PASS "$(openssl rand -hex 16)"
# One key per door (docs/stack-spec.md, "The box's keys"). A box from
# before them had SHARED_API_TOKEN for all four: its STRUT_API_KEY keeps that
# value, so the sessions, invites and file links strut signed with it stay
# good, and the other three are new, so the key strut holds opens nothing
# else. The stack falls back to SHARED_API_TOKEN for any still empty.
old_shared=$(current SHARED_API_TOKEN)
set_if_empty STRUT_API_KEY "${old_shared:-$(openssl rand -hex 32)}"
set_if_empty BIFROST_PROVISIONING_TOKEN "$(openssl rand -hex 32)"
set_if_empty STADEUM_OPS_TOKEN "$(openssl rand -hex 32)"
set_if_empty STRUT_MOTHERSHIP_GRANTS_TOKEN "$(openssl rand -hex 32)"
# What strut sends to add a model provider: a box from before it gets it
# here, and until then strut has nowhere to add one.
set_if_empty STRUT_MOTHERSHIP_PROVIDERS_TOKEN "$(openssl rand -hex 32)"
set_if_empty STRUT_SECRET_KEY "$(openssl rand -hex 32)"
set_if_empty BROWSER_WS_PATH "$(openssl rand -hex 16)"
set_if_empty STADEUM_ENCRYPTION_KEY "$(openssl rand -hex 32)"
set_if_empty STRUT_VOICE_TOKEN "$(openssl rand -hex 32)"
set_if_empty CONNECT_TOKEN "$(openssl rand -hex 32)"
set_if_empty REDIS_PASSWORD "$(openssl rand -hex 32)"
# The treasury's four tokens: random, so never two equal (the daemon and
# strut each refuse that).
set_if_empty DAEMON_ADMIN_TOKEN "$(openssl rand -hex 32)"
set_if_empty DAEMON_RECEIVE_TOKEN "$(openssl rand -hex 32)"
set_if_empty DAEMON_PAY_TOKEN "$(openssl rand -hex 32)"
set_if_empty DAEMON_MESSAGE_TOKEN "$(openssl rand -hex 32)"
# The treasury's key to strut (strut's `sphinx` host).
set_if_empty STRUT_HOST_KEY "$(openssl rand -hex 32)"
set_if_empty AUTH_SECRET "$(openssl rand -base64 32)"
# Logs: rotation, and the optional CloudWatch shipper (off while blank).
ensure LOG_MAX_SIZE 10m
ensure LOG_MAX_FILE 5
ensure COMPOSE_PROFILES ""
ensure CLOUDWATCH_REGION ""
ensure CLOUDWATCH_LOG_GROUP stadeum
ensure CLOUDWATCH_STREAM_PREFIX ""
ensure AWS_ACCESS_KEY_ID ""
ensure AWS_SECRET_ACCESS_KEY ""
chmod 600 "$ENV_FILE"

echo "wrote $ENV_FILE: once the stack is up, an admin sets the provider keys on the Models page"
