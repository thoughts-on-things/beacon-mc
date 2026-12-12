#!/usr/bin/env bash
# The all-in-one Beacon container: admin-rpc (which runs the Minecraft server
# as its child process) and web, side by side, on one volume at /data.
#
#   /data           the Minecraft server's data dir (itzg's layout)
#   /data/.beacon   Beacon's state: database, backups, map tiles, Vantage
#
# Runs as root only long enough to prepare the volume, then drops every
# process to BEACON_UID:BEACON_GID (1000, itzg's default owner of /data).
set -euo pipefail

# Not UID/GID: bash's UID is read-only and always the current user's.
missing=()
for key in EULA VERSION PUBLIC_APP_URL BOOTSTRAP_ADMIN_USERNAME; do
  [[ -n "${!key:-}" ]] || missing+=("$key")
done
# The server image defaults VERSION to LATEST; Beacon pins a real release.
if [[ "${VERSION:-}" =~ ^(LATEST|SNAPSHOT)$ ]]; then missing+=("VERSION (a release like 26.3, not $VERSION)"); fi
if (( ${#missing[@]} > 0 )); then
  echo "beacon: set ${missing[*]} (see https://beacon-mc.io/docs/deploy/all-in-one)" >&2
  exit 64
fi

RUN_UID="${BEACON_UID:-1000}"
RUN_GID="${BEACON_GID:-1000}"
STATE_DIR="${BEACON_STATE_DIR:-/data/.beacon}"

export DB_PATH="${DB_PATH:-$STATE_DIR/db.sqlite}"
export BACKUPS_DIR="${BACKUPS_DIR:-$STATE_DIR/backups}"
export MAP_OUTPUT_DIR="${MAP_OUTPUT_DIR:-$STATE_DIR/map-output}"
export VANTAGE_HOME="${VANTAGE_HOME:-$STATE_DIR/vantage}"
export VANTAGE_ASSETS_DIR="${VANTAGE_ASSETS_DIR:-$STATE_DIR/vantage-assets}"
export VANTAGE_SERVER_CACHE_DIR="${VANTAGE_SERVER_CACHE_DIR:-$STATE_DIR/vantage-server-cache}"
export BEACON_SERVER_STATE_FILE="${BEACON_SERVER_STATE_FILE:-$STATE_DIR/server-host.json}"

mkdir -p /data "$STATE_DIR" "$BACKUPS_DIR" "$MAP_OUTPUT_DIR" \
  "$VANTAGE_HOME" "$VANTAGE_ASSETS_DIR" "$VANTAGE_SERVER_CACHE_DIR"
chown "$RUN_UID:$RUN_GID" /data
chown -R "$RUN_UID:$RUN_GID" "$STATE_DIR"

# Secrets the processes share. Set them on the platform to manage them
# yourself; otherwise each is generated once and kept on the volume.
SECRETS_FILE="$STATE_DIR/secrets.env"
touch "$SECRETS_FILE"
chmod 0600 "$SECRETS_FILE"
chown "$RUN_UID:$RUN_GID" "$SECRETS_FILE"
stored_secret() { sed -n "s/^$1=//p" "$SECRETS_FILE"; }
for key in ADMIN_RPC_TOKEN BEACON_SESSION_SECRET RCON_PASSWORD; do
  if [[ -z "${!key:-}" ]]; then
    value="$(stored_secret "$key")"
    if [[ -z "$value" ]]; then
      value="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
      printf '%s=%s\n' "$key" "$value" >>"$SECRETS_FILE"
    fi
    export "$key=$value"
  fi
done

# Player sign-in goes through the Atlas: register on first boot.
gosu "$RUN_UID:$RUN_GID" node /beacon/register-atlas.mjs "$SECRETS_FILE"
for key in BEACON_AUTH_CLIENT_ID BEACON_AUTH_CLIENT_SECRET; do
  if [[ -z "${!key:-}" ]]; then
    value="$(stored_secret "$key")"
    if [[ -n "$value" ]]; then export "$key=$value"; fi
  fi
done

# web shows players the version to join with; one setting drives both.
export MC_VERSION="${MC_VERSION:-${VERSION:-}}"
WEB_PORT="${PORT:-3000}"
ADMIN_RPC_PORT="${ADMIN_RPC_PORT:-8080}"

pids=()
stopping=0
stop_all() {
  # admin-rpc stops the Minecraft server (and waits for it to save) itself.
  for pid in "${pids[@]}"; do kill -TERM "$pid" 2>/dev/null || true; done
}
trap 'stopping=1; stop_all' TERM INT

cd /opt/beacon/admin-rpc
PORT="$ADMIN_RPC_PORT" ADMIN_RPC_HOST="${ADMIN_RPC_HOST:-127.0.0.1}" \
  gosu "$RUN_UID:$RUN_GID" node apps/admin-rpc/dist/index.js &
pids+=("$!")

cd /opt/beacon/web
PORT="$WEB_PORT" HOSTNAME="${WEB_HOSTNAME:-0.0.0.0}" \
  ADMIN_RPC_URL="${ADMIN_RPC_URL:-http://127.0.0.1:$ADMIN_RPC_PORT}" \
  gosu "$RUN_UID:$RUN_GID" node apps/web/server.js &
pids+=("$!")

# The container lives as long as both do: if either exits, stop the other
# (letting admin-rpc save the world) and exit with the first one's status.
status=0
wait -n "${pids[@]}" || status=$?
stop_all
wait "${pids[@]}" 2>/dev/null || true
if (( stopping )); then exit 0; fi
exit "$status"
