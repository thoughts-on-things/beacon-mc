#!/usr/bin/env bash
#
# Beacon cloud bootstrap: take a fresh Ubuntu VPS to a running, claimable
# beacon with zero interaction. This is the shared first-boot provisioner
# behind every "1-click" path:
#
#   - the DigitalOcean Marketplace image bakes it in (marketplace/digitalocean)
#   - the Vultr Marketplace app and Linode StackScript fetch it at first boot
#   - the Atlas /launch wizard injects config for it via cloud-init user-data
#   - a human can run it directly:  curl -fsSL https://beacon-mc.io/bootstrap.sh | sudo bash
#
# It is idempotent (a marker file short-circuits re-runs), logs everything to
# /var/log/beacon-bootstrap.log, and reports progress to an optional Atlas
# deploy-session callback so the /launch wizard can show live status.
#
# Configuration is read from /etc/beacon/marketplace.env (KEY=VALUE lines, all
# optional — cloud-init `write_files`, Vultr app variables, and Linode UDFs all
# land there). With no config at all it deploys a beacon in custom-domain mode
# on https://<public-ipv4-dashed>.sslip.io with Let's Encrypt.
#
# Resolved by the Atlas when served at /bootstrap.sh; harmless if left as-is
# (the installer then uses its own pinned default).
BEACON_CLI_DEFAULT_VERSION="@BEACON_CLI_DEFAULT_VERSION@"

set -o pipefail
set -u

export HOME="${HOME:-/root}"
export DEBIAN_FRONTEND=noninteractive
export PATH="$HOME/.local/bin:/usr/local/bin:$PATH"

STATE_DIR=/var/lib/beacon
DONE_MARKER="$STATE_DIR/bootstrap.done"
SUMMARY_FILE="$STATE_DIR/first-boot-summary.txt"
LOG_FILE=/var/log/beacon-bootstrap.log
CONFIG_FILE=/etc/beacon/marketplace.env

mkdir -p "$STATE_DIR"
exec > >(tee -a "$LOG_FILE") 2>&1

log() { printf '[beacon-bootstrap] %s %s\n' "$(date -u +%FT%TZ)" "$*"; }

if [ "$(id -u)" -ne 0 ]; then
  echo "beacon bootstrap must run as root" >&2
  exit 1
fi

if [ -f "$DONE_MARKER" ]; then
  log "bootstrap already completed ($DONE_MARKER exists); nothing to do"
  exit 0
fi

# ── Config ───────────────────────────────────────────────────────────────────
# shellcheck disable=SC1090
[ -f "$CONFIG_FILE" ] && . "$CONFIG_FILE"

BEACON_NAME="${BEACON_NAME:-}"
BEACON_DIR="${BEACON_DIR:-/root/beacon}"
BEACON_APP_URL="${BEACON_APP_URL:-}"
BEACON_ACME_EMAIL="${BEACON_ACME_EMAIL:-acme@beacon-mc.io}"
BEACON_PUBLIC_IPV4="${BEACON_PUBLIC_IPV4:-}"
BEACON_CLI_VERSION="${BEACON_CLI_VERSION:-}"
BEACON_INSTALLER_URL="${BEACON_INSTALLER_URL:-https://beacon-mc.io/install.sh}"
MC_VERSION="${MC_VERSION:-}"
MC_MEMORY="${MC_MEMORY:-}"
MC_PORT="${MC_PORT:-25565}"
MC_MOTD="${MC_MOTD:-}"
MC_DIFFICULTY="${MC_DIFFICULTY:-}"
MC_GAME_MODE="${MC_GAME_MODE:-}"
MC_MAX_PLAYERS="${MC_MAX_PLAYERS:-}"
TZ_NAME="${TZ_NAME:-}"
ATLAS_DEPLOY_CALLBACK="${ATLAS_DEPLOY_CALLBACK:-}"
BEACON_DEPLOY_SECRET="${BEACON_DEPLOY_SECRET:-}"

# ── Deploy-session callback (optional; fail-open) ────────────────────────────
# POSTs progress to the Atlas /launch wizard. JSON values are built with
# python3 (present on every Ubuntu cloud image) so quoting is always correct.
report() {
  [ -n "$ATLAS_DEPLOY_CALLBACK" ] && [ -n "$BEACON_DEPLOY_SECRET" ] || return 0
  local payload
  payload=$(python3 - "$@" <<'PY'
import json, sys
args = sys.argv[1:]
body = {"phase": args[0]}
for pair in args[1:]:
    key, _, value = pair.partition("=")
    if value:
        body[key] = int(value) if key == "mcPort" else value
print(json.dumps(body))
PY
) || return 0
  curl -fsS -m 10 --retry 3 --retry-delay 2 \
    -X POST \
    -H "Authorization: Bearer $BEACON_DEPLOY_SECRET" \
    -H "Content-Type: application/json" \
    -d "$payload" \
    "$ATLAS_DEPLOY_CALLBACK" >/dev/null 2>&1 || true
}

write_summary() {
  printf '%s\n' "$1" > "$SUMMARY_FILE"
  # Surface the summary on every SSH / console login.
  cat > /etc/update-motd.d/99-beacon <<'MOTD'
#!/bin/sh
[ -f /var/lib/beacon/first-boot-summary.txt ] && cat /var/lib/beacon/first-boot-summary.txt
MOTD
  chmod +x /etc/update-motd.d/99-beacon
}

fail() {
  local message="$1"
  log "FATAL: $message"
  report error "message=$message"
  write_summary "
═══════════════════════════════════════════════════════════════════
  Beacon setup FAILED: $message

  Logs: /var/log/beacon-bootstrap.log
  Retry: rm -f $DONE_MARKER && bash /opt/beacon/bootstrap.sh
  Help:  https://beacon-mc.io/docs/troubleshooting
═══════════════════════════════════════════════════════════════════
"
  exit 1
}

retry() {
  local attempts="$1"; shift
  local delay=5 i
  for ((i = 1; i <= attempts; i++)); do
    "$@" && return 0
    log "attempt $i/$attempts of '$*' failed; retrying in ${delay}s"
    sleep "$delay"
    delay=$((delay * 2))
  done
  return 1
}

# ── Public IPv4 → app URL ────────────────────────────────────────────────────
# Provider metadata first (DigitalOcean, then the EC2-style endpoint Vultr and
# others serve), then an external echo, then the route source as a last resort.
detect_public_ipv4() {
  local ip
  for probe in \
    "http://169.254.169.254/metadata/v1/interfaces/public/0/ipv4/address" \
    "http://169.254.169.254/latest/meta-data/public-ipv4"; do
    ip=$(curl -fsS -m 3 "$probe" 2>/dev/null) || ip=""
    [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && { echo "$ip"; return 0; }
  done
  ip=$(curl -fsS -m 5 https://checkip.amazonaws.com 2>/dev/null | tr -d '[:space:]') || ip=""
  [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && { echo "$ip"; return 0; }
  ip=$(ip -4 route get 1.1.1.1 2>/dev/null | grep -oP 'src \K[0-9.]+' | head -1) || ip=""
  [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && { echo "$ip"; return 0; }
  return 1
}

# ── Minecraft heap sizing ────────────────────────────────────────────────────
# Mirrors @beacon/shared/memory: stack footprint = heap + max(2G, heap/2)
# off-heap headroom + ~2.75G for admin-rpc (Vantage renderer), web, and the
# ingress proxy. Pick the largest standard heap that leaves the OS ~768M.
pick_mc_memory() {
  local total_kib total_mib usable heap headroom footprint
  total_kib=$(grep -i '^MemTotal:' /proc/meminfo | grep -oP '[0-9]+')
  total_mib=$((total_kib / 1024))
  usable=$((total_mib - 768))
  for heap in 12288 8192 6144 4096 3072 2048; do
    headroom=$((heap / 2)); [ "$headroom" -lt 2048 ] && headroom=2048
    footprint=$((heap + headroom + 2816))
    if [ "$footprint" -le "$usable" ]; then
      echo "$((heap / 1024))G"
      return 0
    fi
  done
  return 1
}

# ── Go ───────────────────────────────────────────────────────────────────────
log "starting (config: $CONFIG_FILE, dir: $BEACON_DIR)"
report installing

if [ -z "$BEACON_PUBLIC_IPV4" ]; then
  BEACON_PUBLIC_IPV4=$(detect_public_ipv4) || fail "could not determine this server's public IPv4 address"
fi
log "public IPv4: $BEACON_PUBLIC_IPV4"

if [ -z "$BEACON_APP_URL" ]; then
  BEACON_APP_URL="https://${BEACON_PUBLIC_IPV4//./-}.sslip.io"
fi
log "dashboard URL: $BEACON_APP_URL"

if [ -z "$MC_MEMORY" ]; then
  MC_MEMORY=$(pick_mc_memory) || fail "this server has too little RAM for a beacon (8 GB minimum)"
fi
log "Minecraft heap: $MC_MEMORY"

# Wait out the apt/dpkg locks a fresh cloud image holds while unattended
# upgrades run, then install prerequisites that are missing. The marketplace
# images bake all of this in, so these branches are no-ops there.
wait_for_apt() {
  local i
  for ((i = 0; i < 60; i++)); do
    if ! fuser /var/lib/dpkg/lock-frontend /var/lib/apt/lists/lock >/dev/null 2>&1; then
      return 0
    fi
    sleep 5
  done
  return 1
}

if ! command -v curl >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
  wait_for_apt || true
  retry 3 apt-get update -q
  retry 3 apt-get install -yq curl python3 ca-certificates
fi

if ! command -v docker >/dev/null 2>&1; then
  log "installing Docker Engine"
  wait_for_apt || fail "apt is locked by another process (unattended upgrades?)"
  retry 3 sh -c 'curl -fsSL https://get.docker.com | sh' || fail "Docker install failed"
fi
docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is unavailable after install"

node_major() { node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0; }
if [ "$(node_major)" -lt 20 ]; then
  log "installing Node.js 22 (NodeSource)"
  wait_for_apt || fail "apt is locked by another process (unattended upgrades?)"
  retry 3 sh -c 'curl -fsSL https://deb.nodesource.com/setup_22.x | bash -' || fail "NodeSource setup failed"
  retry 3 apt-get install -yq nodejs || fail "Node.js install failed"
fi

if ! command -v beacon >/dev/null 2>&1; then
  log "installing the Beacon CLI"
  if [ -z "$BEACON_CLI_VERSION" ] && [ "${BEACON_CLI_DEFAULT_VERSION#@}" = "$BEACON_CLI_DEFAULT_VERSION" ]; then
    BEACON_CLI_VERSION="$BEACON_CLI_DEFAULT_VERSION"
  fi
  retry 3 sh -c "curl -fsSL '$BEACON_INSTALLER_URL' | BEACON_CLI_VERSION='$BEACON_CLI_VERSION' sh" \
    || fail "Beacon CLI install failed"
fi
command -v beacon >/dev/null 2>&1 || fail "beacon CLI missing after install"

# Open the firewall if ufw is present (marketplace images ship it enabled).
if command -v ufw >/dev/null 2>&1; then
  ufw allow OpenSSH >/dev/null 2>&1 || true
  ufw allow 80/tcp >/dev/null 2>&1 || true
  ufw allow 443/tcp >/dev/null 2>&1 || true
  ufw allow "${MC_PORT}/tcp" >/dev/null 2>&1 || true
  ufw --force enable >/dev/null 2>&1 || true
fi

# ── Deploy ───────────────────────────────────────────────────────────────────
report deploying "ipv4=$BEACON_PUBLIC_IPV4" "appUrl=$BEACON_APP_URL"

instance_slug() {
  local slug
  slug=$(printf '%s' "${1:-}" | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9' '-' | sed 's/^-*//; s/-*$//')
  echo "${slug:-beacon}"
}

create_args=(
  "$BEACON_DIR" --yes
  --mode custom
  --app-url "$BEACON_APP_URL"
  --acme-email "$BEACON_ACME_EMAIL"
  --instance "$(instance_slug "$BEACON_NAME")"
  --memory "$MC_MEMORY"
  --mc-port "$MC_PORT"
  --no-color
)
[ -n "$MC_VERSION" ] && create_args+=(--mc-version "$MC_VERSION")
[ -n "$MC_MOTD" ] && create_args+=(--motd "$MC_MOTD")
[ -n "$MC_DIFFICULTY" ] && create_args+=(--difficulty "$MC_DIFFICULTY")
[ -n "$MC_GAME_MODE" ] && create_args+=(--game-mode "$MC_GAME_MODE")
[ -n "$MC_MAX_PLAYERS" ] && create_args+=(--max-players "$MC_MAX_PLAYERS")
[ -n "$TZ_NAME" ] && create_args+=(--timezone "$TZ_NAME")

log "running: beacon create ${create_args[*]}"
beacon create "${create_args[@]}" || fail "beacon create failed — see /var/log/beacon-bootstrap.log"

# `beacon create` only WRITES the deployment files. `beacon up` preflights,
# pulls the pinned images, starts the stack, registers with the Atlas login
# broker, and waits for readiness. The first image pull on a cold host is slow,
# so give readiness a generous timeout.
log "running: beacon up --dir $BEACON_DIR"
beacon up --dir "$BEACON_DIR" --no-color --wait-timeout 900 \
  || fail "beacon up failed — see /var/log/beacon-bootstrap.log"

# ── Claim URL ────────────────────────────────────────────────────────────────
# admin-rpc prints a one-time /claim?token=... URL on first boot; it is the
# only place the token exists. Give it a few minutes on slow hosts.
claim_url=""
for _ in $(seq 1 60); do
  claim_url=$(cd "$BEACON_DIR" && docker compose logs --no-color --tail 500 admin-rpc 2>/dev/null \
    | grep -oE 'https?://[^[:space:]]*/claim\?token=[A-Za-z0-9_-]+|/claim\?token=[A-Za-z0-9_-]+' \
    | tail -1) || claim_url=""
  [ -n "$claim_url" ] && break
  sleep 5
done
case "$claim_url" in
  /*) claim_url="${BEACON_APP_URL}${claim_url}" ;;
esac

mc_address="$BEACON_PUBLIC_IPV4"
[ "$MC_PORT" != "25565" ] && mc_address="$BEACON_PUBLIC_IPV4:$MC_PORT"

if [ -n "$claim_url" ]; then
  report ready "ipv4=$BEACON_PUBLIC_IPV4" "appUrl=$BEACON_APP_URL" "claimUrl=$claim_url" \
    "mcHost=$BEACON_PUBLIC_IPV4" "mcPort=$MC_PORT"
else
  # The stack is up but the claim line wasn't seen — still a success; the
  # operator can mint a fresh claim URL with a restart.
  report ready "ipv4=$BEACON_PUBLIC_IPV4" "appUrl=$BEACON_APP_URL" \
    "mcHost=$BEACON_PUBLIC_IPV4" "mcPort=$MC_PORT"
  claim_url="(run: cd $BEACON_DIR && beacon restart && beacon logs admin-rpc — open the ADMIN CLAIM LINK)"
fi

write_summary "
═══════════════════════════════════════════════════════════════════
  ★ Your beacon is running.

  Dashboard   $BEACON_APP_URL
  Claim admin $claim_url
              (one-time link — claim it before sharing the address)
  Minecraft   $mc_address

  The dashboard certificate is issued on first visit; give it ~a
  minute after boot. Manage from this shell with: beacon status,
  beacon logs, beacon upgrade <version>. Files live in $BEACON_DIR.

  Docs: https://beacon-mc.io/docs
═══════════════════════════════════════════════════════════════════
"

touch "$DONE_MARKER"
log "bootstrap complete: $BEACON_APP_URL"
