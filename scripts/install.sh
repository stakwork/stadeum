#!/usr/bin/env bash
# The check_* functions are called by name, from setting().
# shellcheck disable=SC2329
#
# One command for a Stadeum box on a fresh Linux VM, on any cloud:
#
#   curl -fsSL https://raw.githubusercontent.com/stakwork/stadeum/main/scripts/install.sh | sudo bash
#
# or, from a clone, `sudo scripts/install.sh`. On Ubuntu 22.04, 24.04 or
# 26.04, or Debian 12 or 13, amd64 or arm64, it:
#
#   1. installs Docker Engine and its compose plugin from Docker's apt
#      repository, unless they are there;
#   2. puts a release's stack files in /opt/stadeum/stack (STADEUM_DIR):
#      stadeum-ops's image carries them. On a fresh box that is the stable
#      channel's; after, the release the box's ops runs. It makes .env with
#      the release's scripts/init-env.sh;
#   3. asks for what .env still lacks: the domain, an email for Let's
#      Encrypt, a sign-in provider and, the first time, the org's name and
#      the LiveKit keys calls need (both can be skipped).
#      Model keys are not asked for: an admin sets them on the Models page,
#      which writes them to the gateway and nowhere else (docs/models.md),
#      unless a host that pays for them gives them (STADEUM_MODEL_PROVIDERS);
#   4. checks that DNS points $HOST and strut.$HOST at this machine, which
#      the certificates need, and starts nothing until it does. It says so
#      when mothership.$HOST does not, but starts anyway: only the
#      gateway's route for machines outside the box (pods) needs that one;
#   5. starts the stack, checks that both names answer over https, and says
#      what is left to do.
#
# The box needs no git checkout: each release brings its own stack files,
# and ops puts them in place when it applies one (docs/stack-spec.md,
# "ops"). The box's own changes go in stack/local.yml, which compose reads
# last when it is there, and .env; neither is ever written by a release.
#
# Re-running it is safe: it writes back the stack files of the release that
# runs, and starts the stack again with the same .env. It never runs compose
# beside ops: it waits for a release ops is applying, and stops ops (which
# finishes an update or a backup first) until the stack is up again. It
# never changes a value .env has, unless STADEUM_REPLACE names it (below),
# and never re-pulls an image the box has: ops moves those in its nightly
# window, with a health check and a rollback. A Neo4j version change waits
# for a yes on the terminal.
#
# Restore onto a new box: save the Backups page's restore kit on it, then
#
#   curl -fsSL …/scripts/install.sh | sudo STADEUM_RESTORE=/root/restore.env bash
#
# puts the latest snapshot back (STADEUM_SNAPSHOT=<id> for another) before
# it starts: the volumes and the old box's .env. For another name than the
# old box's, pass STADEUM_HOST too. Stop the old box first: the treasury's
# account comes back too, and two boxes on one account knock each other off
# its broker.
#
# Prepare a box now and set it up later (a VM image, or a box kept ready
# to hand out):
#
#   curl -fsSL …/scripts/install.sh | sudo STADEUM_PREPARE=1 bash
#
# does steps 1 and 2 and pulls every image the release names, then stops.
# It asks nothing and starts nothing, and writes no .env: a prepared box
# holds no secret, so an image made of it is safe to copy. A later run, with
# the answers below or on a terminal, makes .env and does steps 3 to 5, as
# on a fresh box, without the long pull.
#
# A scripted install answers each question with STADEUM_ and the .env name.
# sudo drops the environment, so put them after it:
#
#   curl -fsSL …/scripts/install.sh | sudo STADEUM_HOST=stadeum1.example.com \
#     STADEUM_ACME_EMAIL=admin@example.com STADEUM_AUTH_GOOGLE_ID=… \
#     STADEUM_AUTH_GOOGLE_SECRET=… bash
#
#   STADEUM_HOST, STADEUM_ACME_EMAIL
#   STADEUM_OLD_HOST (optional, never asked: the box's name before it moved
#                             to STADEUM_HOST, whose three names keep
#                             answering here; docs/stack-spec.md, "A box's
#                             old name")
#   STADEUM_AUTH_GOOGLE_ID, STADEUM_AUTH_GOOGLE_SECRET (no secret with a
#                             connect service, below, which holds it)
#   STADEUM_AUTH_MICROSOFT_ENTRA_ID_ID, STADEUM_AUTH_MICROSOFT_ENTRA_ID_SECRET,
#   STADEUM_AUTH_MICROSOFT_ENTRA_ID_ISSUER (the issuer URL, or the tenant ID)
#   STADEUM_SIGNIN_BOUNCE (optional, never asked: https://<bounce>, the one
#                             sign-in callback that boxes under one domain
#                             share; docs/stack-spec.md, "Sign-in through a
#                             bounce")
#   STADEUM_ADMIN_EMAIL (optional: the first admin; blank, whoever signs in
#                             first becomes admin)
#   STADEUM_ORG_NAME (optional)
#   STADEUM_BACKUP_DESTINATION, STADEUM_BACKUP_PASSWORD (optional, never
#                             asked: a host that keeps the box's backups
#                             gives where they go, and their password;
#                             .env.example)
#   STADEUM_STRUT_ARCHIVE_S3_BUCKET, _PREFIX, _REGION, _ENDPOINT, _PROFILE,
#   _ACCESS_KEY_ID, _SECRET_ACCESS_KEY (optional, never asked: a host that
#                             keeps the box's run logs gives where; .env.example)
#   STADEUM_PODS_URL, STADEUM_PODS_TOKEN (optional, never asked: a host that
#                             runs a pods service gives the box its tenant;
#                             plans/pods.md)
#   STADEUM_DAEMON_INVITE     optional, never asked: a Sphinx invite a host
#                             gives, which the treasury's new account starts
#                             from: an LSP that requires one registers no new
#                             account without it (.env.example)
#   STADEUM_CONNECT_GITHUB_CLIENT_ID, STADEUM_CONNECT_GITHUB_CLIENT_SECRET,
#   STADEUM_CONNECT_GITHUB_SLUG (optional, never asked: a GitHub App a host
#                             gives, for people to connect GitHub; its
#                             callback is the box's, or the bounce's;
#                             docs/stack-spec.md, "The connect seam")
#   STADEUM_CONNECT_GOOGLE_CLIENT_ID, STADEUM_CONNECT_GOOGLE_CLIENT_SECRET
#                             (optional, never asked: a Google OAuth client
#                             for people to connect Google, a shared app a
#                             host gives or the box's own; never the
#                             sign-in's; its redirect URI is the box's, or
#                             the bounce's; plans/gmail.md §3)
#   STADEUM_CONNECT_SERVICE_URL, STADEUM_CONNECT_SERVICE_ID,
#   STADEUM_CONNECT_SERVICE_SECRET (optional, never asked: in place of the
#                             two clients above, a host's connect service,
#                             which keeps their secrets, and the box's own
#                             id and secret there; docs/stack-spec.md,
#                             "Through a host's service". Google sign-in
#                             goes through it too when no
#                             STADEUM_AUTH_GOOGLE_SECRET is given)
#   STADEUM_LIVEKIT_API_KEY, STADEUM_LIVEKIT_API_SECRET (optional: calls stay
#                             off without them; STADEUM_LIVEKIT_URL for a
#                             LiveKit server other than the central one)
#   STADEUM_SKIP_DNS_CHECK=1  start without the DNS check, when a load
#                             balancer or proxy sits in front of the box
#   STADEUM_DIR               the box's directory (default /opt/stadeum)
#   STADEUM_PREPARE=1         prepare only (above)
#   STADEUM_MODEL_PROVIDERS   optional, never asked: the model providers a
#                             host that pays for them gives, a JSON list of
#                             { provider, key, url? } (.env.example)
#   STADEUM_SHARED_MODEL_PROVIDERS  the same, for a key the host gives every
#                             box beside each box's own (.env.example)
#   STADEUM_EXA_API_KEY       optional, never asked: an Exa key a host gives,
#                             for strut's web search (.env.example)
#   STADEUM_REPLACE           the answers above, space-separated, whose values
#                             replace what .env has on a re-run, each by its
#                             .env name or its STADEUM_ name (e.g.
#                             'AUTH_GOOGLE_SECRET LIVEKIT_API_SECRET'): how a
#                             host that gives every box the same answers
#                             rotates one. Each needs its answer; every other
#                             value is kept as ever (docs/stack-spec.md,
#                             "Answers replaced")
#
# It refuses STADEUM_DEV_LOGIN: on a public host the password-less dev login
# lets anyone sign in as anyone, and the first to sign in becomes admin.
set -euo pipefail

DEFAULT_BOX=/opt/stadeum
OPS_IMAGE=ghcr.io/stakwork/stadeum-ops
# Where stadeum-ops's image keeps its release (ops/Dockerfile).
RELEASE_DIR=/usr/local/share/stadeum
SUPPORTED="Ubuntu 22.04, 24.04 or 26.04, or Debian 12 or 13, on amd64 or arm64"

say() { printf '%s\n' "$*"; }
step() { printf '\n==> %s\n' "$*"; }
# Why an answer was turned down.
note() { printf '    %s\n' "$*" >&2; }
die() {
  printf '\nstadeum install: %s\n' "$*" >&2
  exit 1
}

# --- The machine ---

# shellcheck source=/dev/null
os_field() { (. /etc/os-release && printf '%s' "${!1:-}"); }

check_system() {
  [ "$(id -u)" = 0 ] || die "run it as root: curl … | sudo bash, or sudo scripts/install.sh"
  [ -r /etc/os-release ] || die "this system has no /etc/os-release; the install supports $SUPPORTED."
  OS_ID=$(os_field ID)
  OS_CODENAME=$(os_field VERSION_CODENAME)
  case "$OS_ID $(os_field VERSION_ID)" in
    "ubuntu 22.04" | "ubuntu 24.04" | "ubuntu 26.04" | "debian 12" | "debian 13") ;;
    *) die "this is $(os_field PRETTY_NAME), and the install supports $SUPPORTED. Anywhere else Docker runs, start the stack by hand: README.md, \"Run the stack\"." ;;
  esac
  ARCH=$(dpkg --print-architecture)
  case "$ARCH" in
    amd64 | arm64) ;;
    *) die "this machine is $ARCH, and the install supports $SUPPORTED." ;;
  esac
  # Questions go to the terminal: under `curl … | bash` the script is stdin.
  TTY=0
  if (: </dev/tty) 2>/dev/null; then TTY=1; fi
}

# No questions from apt or needrestart; wait out a first boot's
# unattended-upgrades rather than fail on its lock.
apt_get() {
  DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 \
    apt-get -qq -o DPkg::Lock::Timeout=300 "$@" >/dev/null
}

install_docker() {
  step "Docker"
  local tools=() docker=()
  command -v curl >/dev/null || tools+=(curl)
  command -v openssl >/dev/null || tools+=(openssl)
  [ -e /etc/ssl/certs/ca-certificates.crt ] || tools+=(ca-certificates)
  if ! docker compose version >/dev/null 2>&1; then
    command -v docker >/dev/null || docker+=(docker-ce docker-ce-cli containerd.io)
    docker+=(docker-compose-plugin)
  fi
  if [ ${#tools[@]} -gt 0 ] || [ ${#docker[@]} -gt 0 ]; then
    say "updating the package lists"
    apt_get update
  fi
  if [ ${#tools[@]} -gt 0 ]; then
    say "installing ${tools[*]}"
    apt_get install -y --no-install-recommends "${tools[@]}"
  fi
  if [ ${#docker[@]} -gt 0 ]; then
    # Docker's own repository, as docs.docker.com/engine/install/ sets it up.
    if ! grep -rqs download.docker.com /etc/apt/sources.list /etc/apt/sources.list.d; then
      install -m 0755 -d /etc/apt/keyrings
      curl -fsSL "https://download.docker.com/linux/$OS_ID/gpg" -o /etc/apt/keyrings/docker.asc
      chmod a+r /etc/apt/keyrings/docker.asc
      printf 'Types: deb\nURIs: https://download.docker.com/linux/%s\nSuites: %s\nComponents: stable\nSigned-By: /etc/apt/keyrings/docker.asc\n' \
        "$OS_ID" "$OS_CODENAME" >/etc/apt/sources.list.d/docker.sources
      apt_get update
    fi
    say "installing ${docker[*]} from download.docker.com"
    apt_get install -y "${docker[@]}"
  fi
  if ! docker info >/dev/null 2>&1 && command -v systemctl >/dev/null; then
    systemctl enable --now docker >/dev/null 2>&1 || true
  fi
  docker info >/dev/null 2>&1 || die "Docker is installed but its daemon does not answer (systemctl status docker)."
  say "Docker $(docker version --format '{{.Server.Version}}'), compose $(docker compose version --short)"
}

# --- ops ---

# ops, the box's upkeep, drives compose itself: an update, a backup, a
# release's hand-over (docs/stack-spec.md, "ops"). Two composes on one stack
# break it, so this writes the stack files and runs compose only while ops
# is stopped: it waits for any one-off ops container (a release being
# applied) to end, then stops the ops service, which first finishes what it
# is doing (its stop_grace_period). start() brings ops up last; a run that
# ends before that starts again the ops it stopped.
ops_containers() {
  docker ps --format '{{.Names}}' --filter label=com.docker.compose.project=stadeum \
    --filter label=com.docker.compose.service=ops --filter "label=com.docker.compose.oneoff=$1"
}

quiet_ops() {
  local oneoff ops
  while :; do
    oneoff=$(ops_containers True)
    if [ -n "$oneoff" ]; then
      say "waiting for ${oneoff//$'\n'/ } to end: ops is applying a release, or a command someone ran"
      # shellcheck disable=SC2086 # one name a line
      docker wait $oneoff >/dev/null 2>&1 || sleep 5
      continue
    fi
    ops=$(ops_containers False)
    [ -n "$ops" ] || return 0
    say "stopping ops while this runs: it finishes what it is doing first"
    STOPPED_OPS=$ops
    # shellcheck disable=SC2086
    docker stop $ops >/dev/null || die "could not stop ops ($ops)"
  done
}

# A compose up cut short (another compose beside it, or killed) can leave
# the container it was recreating under a temporary name, `<12 hex>_<name>`,
# made and never started. The next up takes it for the service and fails on
# it, and put_release could take one for ops, so they go. Only once ops is
# stopped: its own up makes one for a moment.
clear_leftovers() {
  local c
  for c in $(docker ps -a --format '{{.Names}}' --filter label=com.docker.compose.project=stadeum --filter status=created |
    grep -E '^[0-9a-f]{12}_' || true); do
    say "removing $c, left by a compose up that was cut short"
    docker rm "$c" >/dev/null || die "could not remove $c"
  done
}

# On the way out: the ops quiet_ops stopped runs again, unless start() has
# brought it up already.
restart_ops() {
  [ -n "${STOPPED_OPS:-}" ] || return 0
  # shellcheck disable=SC2086
  docker start $STOPPED_OPS >/dev/null 2>&1 || say "ops did not start again: $(compose_cmd) up -d ops"
}

# --- The release ---

locate_box() {
  BOX=${STADEUM_DIR:-$DEFAULT_BOX}
  ENV_FILE=$BOX/.env
}

# unpack IMAGE DIR: the release IMAGE carries (stack/, .env.example,
# scripts/init-env.sh), into DIR. Fails when it carries none.
unpack() {
  local c ok=1
  c=$(docker create "$1") || return 1
  if docker cp "$c:$RELEASE_DIR/." "$2" >/dev/null 2>&1 && [ -f "$2/stack/stadeum.yml" ]; then ok=0; fi
  docker rm "$c" >/dev/null
  return $ok
}

# The release the box gets: the one its ops runs, so a re-run writes back
# what ops last put in place; on a fresh box, or one older than releases,
# the channel's (STADEUM_IMAGE_TAG, default stable).
put_release() {
  step "Stack files: $BOX/stack"
  local ops tag ref
  RELEASE=$(mktemp -d)
  ops=$(docker ps -aq --filter label=com.docker.compose.project=stadeum --filter label=com.docker.compose.service=ops \
    --filter label=com.docker.compose.oneoff=False | head -n 1)
  if [ -n "$ops" ] && unpack "$(docker inspect --format '{{.Image}}' "$ops")" "$RELEASE"; then
    say "the release ops runs ($(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$ops" | cut -c1-7))"
  else
    tag=""
    [ ! -f "$ENV_FILE" ] || tag=$(env_get STADEUM_IMAGE_TAG)
    ref=$OPS_IMAGE:${tag:-stable}
    if ! docker image inspect "$ref" >/dev/null 2>&1 || ! unpack "$ref" "$RELEASE"; then
      say "pulling $ref"
      docker pull --quiet "$ref" >/dev/null || die "could not pull $ref"
      unpack "$ref" "$RELEASE" || die "$ref carries no stack files: it is older than releases. Set STADEUM_IMAGE_TAG in $ENV_FILE to a newer one."
    fi
    say "$ref"
  fi
  [ ! -e "$BOX/.git" ] || say "$BOX is a git checkout: git no longer updates it. Each release brings its own stack files."
  install -d -m 0755 "$BOX" "$BOX/stack"
  cp -R "$RELEASE/stack/." "$BOX/stack/"
}

# --- .env ---

env_get() {
  local v
  v=$(grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2-) || true
  if [[ $v == \'*\' || $v == \"*\" ]]; then v=${v:1:${#v}-2}; fi
  printf '%s' "$v"
}

# Write KEY=VALUE, in place of KEY's line, or at the end. Single-quoted when
# it needs to be: compose reads a single-quoted value as is (no `$`, no `#`).
env_set() {
  local key=$1 value=$2
  case "$value" in *"'"* | *$'\n'*) die "$key: a value with a ' or a line break cannot go in .env this way." ;; esac
  [[ $value =~ ^[A-Za-z0-9_./:@+=,-]*$ ]] || value="'$value'"
  (
    umask 077
    KEY=$key VALUE=$value awk '
      BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["VALUE"] }
      index($0, k "=") == 1 { if (!done) print k "=" v; done = 1; next }
      { print }
      END { if (!done) print k "=" v }' "$ENV_FILE" >"$ENV_FILE.tmp"
  )
  mv "$ENV_FILE.tmp" "$ENV_FILE"
}

refuse_dev_login() {
  local where=""
  [ -z "${STADEUM_DEV_LOGIN:-}" ] || where="the environment"
  if [ -f "$ENV_FILE" ] && [ -n "$(env_get STADEUM_DEV_LOGIN)" ]; then where=$ENV_FILE; fi
  [ -z "$where" ] || die "STADEUM_DEV_LOGIN is set (in $where), and this install refuses it: on a public host the password-less dev login lets anyone sign in as anyone, and the first to sign in becomes admin. Remove it, and sign in with Google or Microsoft."
}

# ask VAR QUESTION [secret]: ANSWER is $VAR when set, else what the terminal
# answers (secrets unechoed), else empty.
ask() {
  local var=$1 question=$2 secret=${3:-}
  ANSWER=${!var:-}
  if [ -n "$ANSWER" ] || [ "$TTY" != 1 ]; then return 0; fi
  printf '%s: ' "$question" >/dev/tty
  if [ -n "$secret" ]; then
    IFS= read -rs ANSWER </dev/tty || die "no answer for $var"
    printf '\n' >/dev/tty
  else
    IFS= read -r ANSWER </dev/tty || die "no answer for $var"
  fi
  ANSWER=${ANSWER#"${ANSWER%%[![:space:]]*}"}
  ANSWER=${ANSWER%"${ANSWER##*[![:space:]]}"}
}

# STADEUM_REPLACE: the answers whose given values replace what .env has,
# each named as .env or the environment names it (AUTH_GOOGLE_SECRET or
# STADEUM_AUTH_GOOGLE_SECRET), and kept by its STADEUM_ name. Each one's
# answer must be given: a replaced value is never blank, and never asked for.
check_replace() {
  local name var names=()
  REPLACE=() REPLACED=()
  read -ra names <<<"${STADEUM_REPLACE:-}"
  for name in "${names[@]}"; do
    [[ $name =~ ^[A-Z][A-Z0-9_]*$ ]] || die "STADEUM_REPLACE: $name is not a .env name."
    var=STADEUM_${name#STADEUM_}
    [ -n "${!var:-}" ] || die "STADEUM_REPLACE names $name, but $var is not given: pass its new value too."
    REPLACE+=("$var")
  done
}

replaces() { [[ " ${REPLACE[*]} " == *" STADEUM_${1#STADEUM_} "* ]]; }

# Every answer STADEUM_REPLACE named was one this run took.
check_replaced() {
  local var
  for var in "${REPLACE[@]}"; do
    [[ " ${REPLACED[*]} " == *" $var "* ]] ||
      die "STADEUM_REPLACE names $var, which this run took no answer for: it is not one of the answers at the top of this script, or it goes with one .env lacks (a client secret with its client ID, LiveKit's secret with its key). Nothing was started."
  done
}

# setting KEY QUESTION CHECK [secret]: keep KEY when .env has it, unless
# STADEUM_REPLACE names it; else take STADEUM_<KEY>, or ask, until CHECK
# accepts ANSWER (it may tidy it, and notes why it does not), and write it.
# CHECK decides whether blank will do.
setting() {
  local key=$1 question=$2 check=$3 secret=${4:-} var=STADEUM_${1#STADEUM_}
  if replaces "$key"; then
    REPLACED+=("$var")
  elif [ -n "$(env_get "$key")" ]; then
    say "kept $key"
    return 0
  fi
  while :; do
    ask "$var" "$question" "$secret"
    if [[ $ANSWER == *"'"* ]]; then
      note "a value with a ' cannot go in .env this way: write it in $ENV_FILE by hand"
    elif "$check"; then
      break
    fi
    [ -z "${!var:-}" ] || die "$var is not a valid $key (above)."
    [ "$TTY" = 1 ] || die "$key is not set, and there is no terminal to ask on: pass $var=…"
  done
  if [ -z "$ANSWER" ]; then
    say "left $key blank"
  else
    env_set "$key" "$ANSWER"
    if [ -n "$secret" ]; then say "set $key"; else say "set $key=$ANSWER"; fi
  fi
}

# An optional setting is asked the first time only (and taken from the
# environment any time).
optional() {
  local var=STADEUM_${1#STADEUM_}
  if [ "$FRESH" = 1 ] || [ -n "${!var:-}" ]; then setting "$@"; fi
}

any() { :; }

given() {
  [ -n "$ANSWER" ] && return 0
  note "it is needed"
  return 1
}

check_host() {
  ANSWER=${ANSWER,,}
  ANSWER=${ANSWER#*://}
  ANSWER=${ANSWER%%/*}
  ANSWER=${ANSWER%.}
  if [ -z "$ANSWER" ]; then
    note "it needs a domain name"
  elif [[ $ANSWER =~ ^[0-9.]+$ ]]; then
    note "a domain name, not an address: the certificates are for names"
  elif [[ $ANSWER == localhost || $ANSWER == *.localhost ]]; then
    note "a public domain name, not $ANSWER"
  elif [[ ! $ANSWER =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$ ]]; then
    note "not a domain name: $ANSWER"
  else
    return 0
  fi
  return 1
}

# The box's old name: a domain name, and not the one it has now.
check_old_host() {
  check_host || return 1
  [ "$ANSWER" != "$HOST_NAME" ] && return 0
  note "the box's old name, not the one it has now ($HOST_NAME)"
  return 1
}

check_email() {
  [[ $ANSWER =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] && return 0
  note "an email address, e.g. admin@example.com"
  return 1
}

check_admin_email() {
  [ -z "$ANSWER" ] && return 0
  ANSWER=${ANSWER,,}
  check_email
}

check_admin_peel_pubkey() {
  [ -z "$ANSWER" ] && return 0
  ANSWER=${ANSWER,,}
  if [[ $ANSWER =~ ^(0[23][0-9a-f]{64})(_0[23][0-9a-f]{64}_[0-9]+)?$ ]]; then
    ANSWER=${BASH_REMATCH[1]}
    return 0
  fi
  note "a 66-hex compressed Peel pubkey (starts with 02 or 03) or full Sphinx address"
  return 1
}

# A JSON list: stadeum-ui reads each entry, and logs any it can't use.
check_model_providers() {
  [[ $ANSWER == \[*\] ]] && return 0
  note 'a JSON list, e.g. [{"provider":"anthropic","key":"sk-…"}]'
  return 1
}

check_google_id() {
  [[ -z $ANSWER || $ANSWER == *.apps.googleusercontent.com ]] && return 0
  note "a Google client ID ends in .apps.googleusercontent.com"
  return 1
}

check_microsoft_id() {
  [[ -z $ANSWER || $ANSWER =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] && return 0
  note "the Application (client) ID, a GUID"
  return 1
}

# The Backups page's fields as a JSON object; stadeum-ui checks the rest,
# and logs what it can't use.
check_pods_url() {
  [[ $ANSWER =~ ^https://[a-z0-9.-]+$ ]] && return 0
  note "an https origin, e.g. https://pods.example.com"
  return 1
}

# A Sphinx invite link; the daemon reads the rest of it.
check_daemon_invite() {
  local link='^sphinx\.chat://\?action=i&[^[:space:]]+$'
  [[ $ANSWER =~ $link ]] && return 0
  note "a Sphinx invite link, sphinx.chat://?action=i&…"
  return 1
}

check_github_client_id() {
  [[ $ANSWER =~ ^[A-Za-z0-9._-]+$ ]] && return 0
  note "the GitHub App's Client ID, on its settings page (e.g. Iv23li…)"
  return 1
}

check_github_slug() {
  ANSWER=${ANSWER,,}
  [[ $ANSWER =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]] && return 0
  note "the App's name in github.com/apps/<slug>"
  return 1
}

check_connect_service_url() {
  ANSWER=${ANSWER,,}
  ANSWER=${ANSWER%/}
  [[ $ANSWER =~ ^https://[a-z0-9.-]+(:[0-9]+)?$ ]] && return 0
  note "an https origin, e.g. https://connect.example.com"
  return 1
}

check_connect_service_id() {
  [[ $ANSWER =~ ^[A-Za-z0-9_-]{1,64}$ ]] && return 0
  note "letters, digits, - and _, at most 64"
  return 1
}

check_backup_destination() {
  [[ $ANSWER == \{*\} ]] && return 0
  note 'a JSON object, e.g. {"kind":"s3","bucket":"…","accessKeyId":"…","secretAccessKey":"…"}'
  return 1
}

check_backup_password() {
  [ ${#ANSWER} -ge 16 ] && return 0
  note "at least 16 characters"
  return 1
}

check_issuer() {
  if [[ $ANSWER == https://* ]]; then
    return 0
  elif [[ $ANSWER =~ ^[A-Za-z0-9.-]+$ ]]; then
    ANSWER=https://login.microsoftonline.com/$ANSWER/v2.0
    return 0
  fi
  note "the Directory (tenant) ID on the app's Overview, or https://login.microsoftonline.com/<tenant-id>/v2.0"
  return 1
}

# The bounce is an https origin, at the box's parent domain or a name in
# it: it sends people back to <label>.<that domain>.
check_bounce() {
  local host parent=${HOST_NAME#*.}
  ANSWER=${ANSWER,,}
  ANSWER=${ANSWER%/}
  host=${ANSWER#https://}
  if [[ $ANSWER != https://* || ! $host =~ ^[a-z0-9.-]+$ ]]; then
    note "an https origin, e.g. https://auth.example.com"
  elif [ "$host" != "$parent" ] && [ "${host#*.}" != "$parent" ]; then
    note "a bounce for $HOST_NAME is at $parent or a name in it, e.g. https://auth.$parent"
  else
    return 0
  fi
  return 1
}

signin_ids() { printf '%s' "$(env_get AUTH_GOOGLE_ID)$(env_get AUTH_MICROSOFT_ENTRA_ID_ID)"; }

# Where the providers send people back: the bounce, when the box has one.
callback_base() {
  local bounce
  bounce=$(env_get STADEUM_SIGNIN_BOUNCE)
  printf '%s' "${bounce:-https://$HOST_NAME}"
}

signin_help() {
  if [ "$TTY" != 1 ] || [ -n "${SIGNIN_HELP:-}" ]; then return 0; fi
  SIGNIN_HELP=1
  say ""
  say "Sign-in: Google, Microsoft, or both (Enter skips one). Each needs an OAuth client:"
  say "  Google     console.cloud.google.com → APIs & Services → Credentials → Create"
  say "             credentials → OAuth client ID → Web application, with the redirect URI"
  say "             $(callback_base)/api/auth/callback/google"
  say "  Microsoft  entra.microsoft.com → App registrations → New registration → Web,"
  say "             with the redirect URI"
  say "             $(callback_base)/api/auth/callback/microsoft-entra-id"
  say "             then Certificates & secrets → New client secret"
}

# Whether Google sign-in goes through a host's connect service: there is one,
# and the box has no secret for its Google client, nor is it given one.
google_through_service() {
  [ -n "$(env_get CONNECT_SERVICE_URL)" ] && [ -z "$(env_get AUTH_GOOGLE_SECRET)${STADEUM_AUTH_GOOGLE_SECRET:-}" ]
}

# provider NAME CHECK ID SECRET [ISSUER]: its client, asked when nothing can
# sign in yet, the first time, or when the environment names one. Google's
# secret isn't asked when a connect service holds it.
provider() {
  local name=$1 check=$2 id=$3 secret=$4 issuer=${5:-} var=STADEUM_$3
  if [ -z "$(env_get "$id")" ]; then
    [ "$FRESH" = 1 ] || [ -z "$(signin_ids)" ] || [ -n "${!var:-}" ] || return 0
    [ -n "${!var:-}" ] || signin_help
  fi
  setting "$id" "$name client ID" "$check"
  [ -n "$(env_get "$id")" ] || return 0
  if [ "$name" = Google ] && google_through_service; then
    say "Google sign-in goes through $(env_get CONNECT_SERVICE_URL)"
    return 0
  fi
  setting "$secret" "$name client secret" given secret
  [ -z "$issuer" ] || setting "$issuer" "Microsoft Directory (tenant) ID" check_issuer
}

configure() {
  step "Settings: $ENV_FILE"
  # .env.example's HOST is a laptop's (stack/dev.yml): on a server it is unset.
  case "$(env_get HOST)" in localhost | *.localhost) env_set HOST "" ;; esac
  setting HOST "Domain name for this server (e.g. stadeum1.example.com)" check_host
  HOST_NAME=$(env_get HOST)
  # A box that moved to HOST from another name, as a host that moves boxes
  # gives it: the old name's three keep answering. Taken only when given.
  [ -z "${STADEUM_OLD_HOST:-}" ] || setting OLD_HOST "The box's old domain name" check_old_host
  setting ACME_EMAIL "Email for Let's Encrypt" check_email
  [ -z "${STADEUM_SIGNIN_BOUNCE:-}" ] || setting STADEUM_SIGNIN_BOUNCE "Sign-in bounce" check_bounce
  # A host's connect service, taken only when given, with the box's own id
  # and secret there: in place of the connect seam's two clients (below), and
  # of the Google sign-in client's secret, so before it is asked for.
  [ -z "${STADEUM_CONNECT_SERVICE_URL:-}" ] || setting CONNECT_SERVICE_URL "Connect service" check_connect_service_url
  if [ -n "$(env_get CONNECT_SERVICE_URL)" ]; then
    setting CONNECT_SERVICE_ID "Connect service ID" check_connect_service_id
    setting CONNECT_SERVICE_SECRET "Connect service secret" given secret
  fi
  while :; do
    provider Google check_google_id AUTH_GOOGLE_ID AUTH_GOOGLE_SECRET
    provider Microsoft check_microsoft_id AUTH_MICROSOFT_ENTRA_ID_ID AUTH_MICROSOFT_ENTRA_ID_SECRET AUTH_MICROSOFT_ENTRA_ID_ISSUER
    [ -z "$(signin_ids)" ] || break
    [ -z "${STADEUM_ADMIN_PEEL_PUBKEY:-}" ] && [ -z "$(env_get STADEUM_ADMIN_PEEL_PUBKEY)" ] || break
    [ "$TTY" = 1 ] || die "no sign-in provider: pass STADEUM_AUTH_GOOGLE_ID and STADEUM_AUTH_GOOGLE_SECRET, Microsoft's STADEUM_AUTH_MICROSOFT_ENTRA_ID_*, or STADEUM_ADMIN_PEEL_PUBKEY."
    note "one sign-in provider is needed: a server has no other way in"
  done
  optional STADEUM_ADMIN_EMAIL "The first admin's email (Enter: whoever signs in first becomes admin)" check_admin_email
  optional STADEUM_ADMIN_PEEL_PUBKEY "The first admin's Peel pubkey or Sphinx address (Enter to skip)" check_admin_peel_pubkey
  optional STADEUM_ORG_NAME "Your organisation's name, shown beside the logo (Enter: the first part of the address)" any
  [ -z "${STADEUM_MODEL_PROVIDERS:-}" ] || setting STADEUM_MODEL_PROVIDERS "Model providers" check_model_providers secret
  [ -z "${STADEUM_SHARED_MODEL_PROVIDERS:-}" ] || setting STADEUM_SHARED_MODEL_PROVIDERS "Shared model providers" check_model_providers secret
  [ -z "${STADEUM_EXA_API_KEY:-}" ] || setting EXA_API_KEY "Exa API key" any secret
  # Calls: the LiveKit server's keys. Without them the box runs with calls off.
  optional LIVEKIT_URL "LiveKit server for calls (Enter for wss://livekit.sphinx.chat)" any
  optional LIVEKIT_API_KEY "LiveKit API key for calls (Enter to skip: calls stay off)" any
  [ -z "$(env_get LIVEKIT_API_KEY)" ] || setting LIVEKIT_API_SECRET "LiveKit API secret" given secret
  [ -z "${STADEUM_BACKUP_DESTINATION:-}" ] || setting STADEUM_BACKUP_DESTINATION "Backup destination" check_backup_destination secret
  [ -z "${STADEUM_BACKUP_PASSWORD:-}" ] || setting STADEUM_BACKUP_PASSWORD "Backup password" check_backup_password secret
  # Strut's run archive, from a host that keeps the box's run logs: each
  # value taken only when given.
  local name var secret
  for name in BUCKET PREFIX REGION ENDPOINT PROFILE ACCESS_KEY_ID SECRET_ACCESS_KEY; do
    var=STADEUM_STRUT_ARCHIVE_S3_$name secret=""
    [ "$name" != SECRET_ACCESS_KEY ] || secret=secret
    [ -z "${!var:-}" ] || setting "STRUT_ARCHIVE_S3_$name" "Run archive $name" any "$secret"
  done
  # Pods: the box's tenant of a pods service, from a host that runs one
  # (plans/pods.md). Each taken only when given.
  [ -z "${STADEUM_PODS_URL:-}" ] || setting PODS_URL "Pods service" check_pods_url
  [ -z "${STADEUM_PODS_TOKEN:-}" ] || setting PODS_TOKEN "Pods token" any secret
  # The invite the treasury's new account starts from, a host's: taken only
  # when given.
  [ -z "${STADEUM_DAEMON_INVITE:-}" ] || setting DAEMON_INVITE "Treasury invite" check_daemon_invite secret
  # GitHub for the connect seam: a GitHub App a host gives, taken only when
  # given, its client secret with its client ID.
  [ -z "${STADEUM_CONNECT_GITHUB_CLIENT_ID:-}" ] || setting CONNECT_GITHUB_CLIENT_ID "GitHub App client ID" check_github_client_id
  [ -z "$(env_get CONNECT_GITHUB_CLIENT_ID)" ] || setting CONNECT_GITHUB_CLIENT_SECRET "GitHub App client secret" given secret
  [ -z "${STADEUM_CONNECT_GITHUB_SLUG:-}" ] || setting CONNECT_GITHUB_SLUG "GitHub App slug" check_github_slug
  # Google for the connect seam: a shared app a host gives, or the box's
  # own, never the sign-in's; taken only when given, its client secret with
  # its client ID.
  [ -z "${STADEUM_CONNECT_GOOGLE_CLIENT_ID:-}" ] || setting CONNECT_GOOGLE_CLIENT_ID "Google connect client ID" check_google_id
  [ -z "$(env_get CONNECT_GOOGLE_CLIENT_ID)" ] || setting CONNECT_GOOGLE_CLIENT_SECRET "Google connect client secret" given secret
  check_replaced
}

# --- DNS ---

public_ipv4() {
  local url ip
  for url in https://api.ipify.org https://ipv4.icanhazip.com; do
    ip=$(curl -4 -fsS --max-time 5 "$url" 2>/dev/null | tr -d '[:space:]') || continue
    if [[ $ip =~ ^[0-9]+(\.[0-9]+){3}$ ]]; then
      printf '%s' "$ip"
      return 0
    fi
  done
}

# A DNS answer from a public resolver, over https: what the world (and Let's
# Encrypt) sees, past /etc/hosts and any local cache.
doh() {
  curl -fsS --max-time 5 -H 'accept: application/dns-json' "https://cloudflare-dns.com/dns-query?name=$1&type=$2" 2>/dev/null ||
    curl -fsS --max-time 5 "https://dns.google/resolve?name=$1&type=$2" 2>/dev/null
}

# The addresses in a DNS answer that match PATTERN (a CNAME's is a name).
answers() { printf '%s\n' "$1" | grep -oE '"data": ?"[^"]*"' | cut -d'"' -f4 | grep -E "$2" || true; }

dns_addresses() {
  local a aaaa
  if a=$(doh "$1" A) && aaaa=$(doh "$1" AAAA); then
    { answers "$a" '^[0-9]+(\.[0-9]+){3}$'; answers "$aaaa" ':'; } | tr 'A-F' 'a-f' | sort -u
  else
    # No public resolver answers: the system's.
    getent ahosts "$1" | awk '{ print $1 }' | sort -u || true
  fi
}

# A line for each NAME that does not point at this machine alone.
dns_problems() {
  local mine=$1 name addrs addr wrong
  shift
  for name in "$@"; do
    addrs=$(dns_addresses "$name")
    wrong=""
    for addr in $addrs; do
      grep -qxF "$addr" <<<"$mine" || wrong+=" $addr"
    done
    if [ -z "$addrs" ]; then
      printf '  %s has no address\n' "$name"
    elif [ -n "$wrong" ]; then
      printf '  %s points at%s: not this machine\n' "$name" "$wrong"
    fi
  done
}

check_dns() {
  step "DNS"
  if [ "${STADEUM_SKIP_DNS_CHECK:-}" = 1 ]; then
    say "not checked (STADEUM_SKIP_DNS_CHECK=1)"
    return 0
  fi
  local public mine problems shown=""
  public=$(public_ipv4)
  mine=$({ printf '%s\n' "$public"; hostname -I 2>/dev/null | tr ' ' '\n'; } | grep . | tr 'A-F' 'a-f' | sort -u || true)
  while :; do
    problems=$(dns_problems "$mine" "$HOST_NAME" "strut.$HOST_NAME")
    if [ -z "$problems" ]; then
      say "$HOST_NAME and strut.$HOST_NAME point here${public:+ ($public)}"
      check_mothership_dns "$mine" "$public"
      check_old_dns "$mine" "$public"
      return 0
    fi
    if [ "$problems" != "$shown" ]; then
      say "$problems"
      if [ -z "$shown" ]; then
        say ""
        say "The certificates need both names to point at this machine. At your DNS provider, create:"
        say "  A  $HOST_NAME             ${public:-<the public IPv4 address of this machine>}"
        say "  A  strut.$HOST_NAME       ${public:-<the same address>}"
        say "  A  mothership.$HOST_NAME  ${public:-<the same address>}   (for pods' model calls)"
        say "and remove any other A or AAAA record on the names."
        [ "$TTY" != 1 ] || say "Waiting for them, checking every 15 s (Ctrl-C stops; run this again later). Nothing starts until then."
      fi
      shown=$problems
    fi
    [ "$TTY" = 1 ] || die "DNS does not point here yet, so nothing was started: run this again once it does. Behind a load balancer or proxy, STADEUM_SKIP_DNS_CHECK=1 skips the check."
    sleep 15
  done
}

# mothership.$HOST: the gateway's route for a machine outside the box that
# strut grants model calls (a pod's apps, docs/models.md). Nothing else
# needs it, so the box starts without it, and Caddy fetches its certificate
# once it points here.
check_mothership_dns() {
  local problem
  problem=$(dns_problems "$1" "mothership.$HOST_NAME")
  [ -n "$problem" ] || return 0
  say "$problem"
  say "  Pods can't call models until it does. At your DNS provider, create:"
  say "  A  mothership.$HOST_NAME  ${2:-<the same address as $HOST_NAME>}"
}

# OLD_HOST's names, after a move: Caddy serves them once they point here,
# as they did before. Nothing else needs them, so the box starts without.
check_old_dns() {
  local old problems
  old=$(env_get OLD_HOST)
  [ -n "$old" ] || return 0
  problems=$(dns_problems "$1" "$old" "strut.$old" "mothership.$old")
  if [ -z "$problems" ]; then
    say "$old's names point here too"
    return 0
  fi
  say "$problems"
  say "  The old name ($old) answers here once its names point here. Each wants:"
  say "  A  <name>  ${2:-<the same address as $HOST_NAME>}"
}

# --- The stack ---

# The compose files: the release's, then the images an admin added (ops
# writes stack/images.yml) and the box's own local.yml, each when it is there.
compose_files() {
  printf '%s' "-f stack/stadeum.yml"
  [ ! -f "$BOX/stack/images.yml" ] || printf '%s' " -f stack/images.yml"
  [ ! -f "$BOX/stack/local.yml" ] || printf '%s' " -f stack/local.yml"
}

# compose on .env alone: a variable in this shell must not override it.
# STACK_ENV names another env file (prepare's, when the box has no .env).
compose() {
  local files
  read -ra files <<<"$(compose_files)"
  (cd "$BOX" && env -i PATH="$PATH" HOME="${HOME:-/root}" docker compose --env-file "${STACK_ENV:-.env}" "${files[@]}" "$@")
}

# The command a person runs, for the messages.
compose_cmd() { printf 'cd %s && docker compose --env-file .env %s' "$BOX" "$(compose_files)"; }

# STADEUM_RESTORE: a snapshot back onto this box, before it starts.
restore() {
  [ -n "${STADEUM_RESTORE:-}" ] || return 0
  step "Restore"
  [ -f "$STADEUM_RESTORE" ] || die "STADEUM_RESTORE names no file: $STADEUM_RESTORE (the Backups page's restore kit)"
  [ -z "$(compose ps -q)" ] || die "the stack is running here: a restore is for a new server (or stop it first: $(compose_cmd) down)."
  say "The treasury's account comes back with it: stop the server this backup came from, if it still runs, or the two knock each other off the wallet's broker."
  compose run --rm --no-deps --env-from-file "$STADEUM_RESTORE" ops restore ${STADEUM_SNAPSHOT:+"$STADEUM_SNAPSHOT"} ||
    die "the restore failed (above): nothing was started."
  # The snapshot's .env names the old box: STADEUM_HOST names this one (configure checks it).
  [ -z "${STADEUM_HOST:-}" ] || env_set HOST ""
}

# Neo4j cannot open a store a newer version wrote: it moves only when a
# person says so, after a backup (AGENTS.md, rule 7).
neo4j_guard() {
  local running wanted reply
  running=$(compose ps -a --format '{{.Image}}' neo4j 2>/dev/null | head -n 1) || true
  wanted=$(compose config --images neo4j)
  if [ -z "$running" ] || [ "$running" = "$wanted" ]; then return 0; fi
  say "Neo4j would move from $running to $wanted."
  say "It cannot open a store a newer version wrote: back up first (Organisation → Backups)."
  [ "$TTY" = 1 ] || die "not started: Neo4j moves only on a yes, so run this on a terminal."
  printf 'Move Neo4j to %s now? [y/N] ' "$wanted" >/dev/tty
  IFS= read -r reply </dev/tty || reply=""
  [[ $reply == [yY]* ]] || die "not started: Neo4j stays on $running."
}

# Pull only what is missing: ops moves the rest, in its window. Each image
# must be built for this machine.
pull_images() {
  local arch img built bad=""
  arch=$(docker version --format '{{.Server.Arch}}')
  for img in $(compose config --images | sort -u); do
    if ! docker image inspect "$img" >/dev/null 2>&1; then
      say "pulling $img"
      docker pull --quiet "$img" >/dev/null || die "could not pull $img"
    fi
    built=$(docker image inspect --format '{{.Architecture}}' "$img")
    [ "$built" = "$arch" ] || bad+=" $img ($built)"
  done
  [ -z "$bad" ] || die "this machine is $arch, and these images have no $arch build:$bad. Run stadeum on a machine they are built for."
}

# STADEUM_PREPARE=1: the images too, then stop. A box with no .env keeps
# none: a throwaway one, with the release's defaults, names the images.
prepare() {
  local env=$ENV_FILE had=1
  if [ ! -f "$env" ]; then
    had=0
    env=$RELEASE/.env
    "$RELEASE/scripts/init-env.sh" "$env" >/dev/null
  fi
  step "Images"
  STACK_ENV=$env pull_images
  rm -rf "$RELEASE"
  step "Prepared: $BOX"
  say "Docker, the release's stack files and its images are here. Nothing was asked, started or stopped."
  [ "$had" = 1 ] || say "There is no .env yet, so nothing here is secret: an image of this machine is safe to copy."
  say "Run this again without STADEUM_PREPARE, with the answers or on a terminal, to set stadeum up and start it."
}

start() {
  local rest
  step "Stack"
  pull_images
  neo4j_guard
  say "starting: the first start seeds the graph and fetches strut's models, a few minutes"
  # ops last: its first pass must not start an update or a backup while
  # this up still waits for the rest.
  rest=$(compose config --services | grep -vx ops) || die "the compose files do not read (above)"
  # shellcheck disable=SC2086 # one service a line
  compose up -d --wait $rest || without_treasury "$rest"
  compose up -d --wait ops || die "ops did not start. See: $(compose_cmd) logs ops"
  STOPPED_OPS=""
}

# The treasury connects out to its LSP. While it can't reach it, it restarts
# and is never healthy, and the rest of the box works without it: only the
# wallet, Support and @jamie in tribes are down. So that alone is a warning,
# and a host's re-run (new answers, a move) still lands (2026-12-21, when
# the LSP was closed to the boxes). Anything else unhealthy stops the install.
without_treasury() {
  local others
  others=$(grep -vx treasury <<<"$1") || true
  # shellcheck disable=SC2086 # one service a line
  if [ "$others" = "$1" ] || ! compose up -d --wait $others; then
    die "the stack did not come up healthy. See: $(compose_cmd) ps (then … logs <service>)"
  fi
  [ "$(compose ps --format '{{.Health}}' treasury)" = healthy ] ||
    say "warning: the treasury (the wallet, Support, @jamie in tribes) is not up, most likely because its LSP can't be reached. Everything else is. See: $(compose_cmd) logs treasury"
}

# Caddy on this machine answers NAME with a trusted certificate.
answers_https() {
  curl -fsS --max-time 10 -o /dev/null --resolve "$1:$HTTPS_PORT:127.0.0.1" "https://$1:$HTTPS_PORT$2" 2>/dev/null
}

check_https() {
  local i
  HTTPS_PORT=$(env_get HTTPS_PORT)
  HTTPS_PORT=${HTTPS_PORT:-443}
  say "waiting for the certificates"
  for i in $(seq 1 36); do
    if answers_https "$HOST_NAME" /api/health && answers_https "strut.$HOST_NAME" /health; then return 0; fi
    [ "$i" = 36 ] || sleep 5
  done
  return 1
}

finish() {
  local ok=1 admin
  check_https || ok=0
  if [ "$ok" = 1 ]; then
    step "Stadeum is up: https://$HOST_NAME"
  else
    step "Stadeum is running, but https://$HOST_NAME has no certificate yet"
    say "Caddy keeps trying. Open ports 80 and 443, then see what it says:"
    say "  $(compose_cmd) logs caddy"
  fi
  say ""
  if [ -n "$(env_get STADEUM_SIGNIN_BOUNCE)" ]; then
    say "  Sign-in goes through the bounce at $(callback_base): its redirect URLs, registered"
    say "  once for every server it serves, are"
  else
    say "  Register the sign-in redirect URLs, in each provider's OAuth client:"
  fi
  # Through a host's connect service, the apps call back to it, not here.
  google_through_service || say "    Google     $(callback_base)/api/auth/callback/google"
  say "    Microsoft  $(callback_base)/api/auth/callback/microsoft-entra-id"
  if [ -z "$(env_get CONNECT_SERVICE_URL)" ]; then
    [ -z "$(env_get CONNECT_GITHUB_CLIENT_ID)" ] || say "    GitHub     $(callback_base)/api/connect/github/callback (the App's one callback URL)"
    [ -z "$(env_get CONNECT_GOOGLE_CLIENT_ID)" ] || say "    Google     $(callback_base)/api/connect/google/callback (the connect app's, not the sign-in's)"
  fi
  say "  Keep ports 80 and 443 (TCP, and 443 UDP) open to the internet, in the cloud's"
  say "  firewall or security group: Caddy renews the certificates through them."
  admin=$(env_get STADEUM_ADMIN_EMAIL)
  admin_peel=$(env_get STADEUM_ADMIN_PEEL_PUBKEY)
  if [ -n "$admin" ] && [ -n "$admin_peel" ]; then
    say "  Sign in as $admin (or with Peel pubkey ${admin_peel:0:8}…${admin_peel: -6}): that person becomes admin."
  elif [ -n "$admin" ]; then
    say "  Sign in as $admin: that person becomes admin, and nobody else can."
  elif [ -n "$admin_peel" ]; then
    say "  Sign in with Peel (${admin_peel:0:8}…${admin_peel: -6}): that person is bootstrapped as admin."
  else
    say "  Sign in first: the first person to sign in becomes admin."
  fi
  if [ -n "$(env_get STADEUM_MODEL_PROVIDERS)" ]; then
    say "  The model keys are given (STADEUM_MODEL_PROVIDERS): pick the models people may use"
    say "  on Organisation → Models."
  else
    say "  Then set the model keys and the models people may use: Organisation → Models."
  fi
  if [ -n "$(env_get STADEUM_BACKUP_DESTINATION)" ]; then
    say "  Backups are on, to the destination given (STADEUM_BACKUP_DESTINATION): keep the"
    say "  password Organisation → Backups shows off this server."
  else
    say "  And set up backups: Organisation → Backups."
  fi
  say ""
  say "  The settings are in $ENV_FILE, and your own compose changes go in"
  say "  $BOX/stack/local.yml: a release never touches either. ops keeps the rest"
  say "  current (Organisation → Updates). Run this again to restart with them."
  [ "$ok" = 1 ] || exit 1
}

main() {
  check_system
  locate_box
  refuse_dev_login
  check_replace
  if [ "${STADEUM_PREPARE:-}" = 1 ] && [ -n "${STADEUM_RESTORE:-}" ]; then
    die "STADEUM_PREPARE and STADEUM_RESTORE together: a restore starts stadeum. Prepare first, then run again with STADEUM_RESTORE alone."
  fi
  install_docker
  trap restart_ops EXIT
  trap 'exit 130' INT TERM
  quiet_ops
  clear_leftovers
  put_release
  if [ "${STADEUM_PREPARE:-}" = 1 ]; then
    prepare
    return 0
  fi
  FRESH=0
  [ -f "$ENV_FILE" ] || FRESH=1
  "$RELEASE/scripts/init-env.sh" "$ENV_FILE" >/dev/null
  rm -rf "$RELEASE"
  restore
  configure
  check_dns
  start
  finish
}

# The whole script is read before anything runs: under `curl … | bash` a
# half-downloaded script must do nothing.
main "$@"
exit
