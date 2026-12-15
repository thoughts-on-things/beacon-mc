#!/usr/bin/env bash
# The all-in-one Beacon container: admin-rpc (which runs the Minecraft server
# as its child process) and web, side by side, on one volume at /data.
#
# The supervisor prepares fixed directories on the volume. No recursive
# ownership changes or privileged writes through game-controlled paths.
set -euo pipefail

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

if [[ "${EULA^^}" != TRUE || ! "$VERSION" =~ ^[0-9]+\.[0-9]+(\.[0-9]+)?$ ]]; then
  echo "beacon: set EULA=TRUE and pin a Minecraft release in VERSION" >&2
  exit 64
fi

# The sticky bit keeps minecraft from replacing the state directory. Both
# admin and the game write world files as group minecraft. Web can traverse
# /data to its shared database and map, but cannot read server.properties.
umask 0007
STATE_DIR=/data/.beacon-state
if [[ -L "$STATE_DIR" ]]; then echo "beacon: unsafe state directory" >&2; exit 1; fi
install -d -o beacon-admin -g minecraft -m 1771 /data
install -d -o root -g beacon-web -m 0750 "$STATE_DIR"
for dir in private db map-output; do
  if [[ -L "$STATE_DIR/$dir" ]]; then echo "beacon: unsafe state directory" >&2; exit 1; fi
done
install -d -o beacon-admin -g beacon-admin -m 0700 "$STATE_DIR/private"
install -d -o beacon-admin -g beacon-web -m 2770 "$STATE_DIR/db"
install -d -o beacon-admin -g beacon-web -m 2750 "$STATE_DIR/map-output"
export DB_PATH="$STATE_DIR/db/db.sqlite"
if [[ ! -e "$DB_PATH" ]]; then gosu beacon-admin touch "$DB_PATH"; fi
export MAP_OUTPUT_DIR="$STATE_DIR/map-output"
export BACKUPS_DIR="$STATE_DIR/private/backups"
export VANTAGE_HOME="$STATE_DIR/private/vantage"
export VANTAGE_ASSETS_DIR="$STATE_DIR/private/vantage-assets"
export VANTAGE_SERVER_CACHE_DIR="$STATE_DIR/private/vantage-server-cache"
export BEACON_SERVER_STATE_FILE="$STATE_DIR/private/server-host.json"
gosu beacon-admin mkdir -p "$BACKUPS_DIR" "$VANTAGE_HOME" "$VANTAGE_ASSETS_DIR" "$VANTAGE_SERVER_CACHE_DIR"

# Secrets the processes share. Set them on the platform to manage them
# yourself; otherwise each is generated once and kept on the volume.
SECRETS_FILE="$STATE_DIR/secrets.env"
if [[ -L "$SECRETS_FILE" ]]; then echo "beacon: unsafe secrets file" >&2; exit 1; fi
touch "$SECRETS_FILE"
chmod 0600 "$SECRETS_FILE"
chown root:root "$SECRETS_FILE"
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

# Never mix a platform credential with one from a previous registration.
if [[ -n "${BEACON_AUTH_CLIENT_ID:-}" && -z "${BEACON_AUTH_CLIENT_SECRET:-}" ]] ||
   [[ -z "${BEACON_AUTH_CLIENT_ID:-}" && -n "${BEACON_AUTH_CLIENT_SECRET:-}" ]]; then
  echo "beacon: set both Atlas client credentials or neither" >&2
  exit 64
fi
# Player sign-in goes through the Atlas: register on first boot.
AUTH_FILE="$STATE_DIR/private/atlas.env"
gosu beacon-admin node /beacon/register-atlas.mjs "$AUTH_FILE"
if [[ -z "${BEACON_AUTH_CLIENT_ID:-}" ]] && gosu beacon-admin grep -Fqx "BEACON_AUTH_ISSUER=${BEACON_AUTH_ISSUER%/}" "$AUTH_FILE"; then
  for key in BEACON_AUTH_CLIENT_ID BEACON_AUTH_CLIENT_SECRET; do
    value="$(gosu beacon-admin sed -n "s/^$key=//p" "$AUTH_FILE")"
    if [[ -n "$value" ]]; then export "$key=$value"; fi
  done
fi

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
PORT="$ADMIN_RPC_PORT" ADMIN_RPC_HOST=127.0.0.1 HOME="$STATE_DIR/private" \
  gosu beacon-admin admin-node apps/admin-rpc/dist/index.js &
pids+=("$!")

# Web has no game credentials or filesystem access to private state.
while IFS= read -r key; do
  case "$key" in
    PATH|LANG|TZ|NODE_ENV|DB_PATH|MAP_OUTPUT_DIR|ADMIN_RPC_TOKEN|PUBLIC_APP_URL|BOOTSTRAP_ADMIN_USERNAME) ;;
    BEACON_SESSION_SECRET|BEACON_AUTH_ISSUER|BEACON_AUTH_INTERNAL_URL|BEACON_AUTH_CLIENT_ID|BEACON_AUTH_CLIENT_SECRET) ;;
    BEACON_ATLAS_URL|BEACON_ATLAS_INTERNAL_URL|BEACON_TRUST_PROXY_HEADERS|BEACON_VERSION) ;;
    MC_VERSION|MC_PUBLIC_HOST|MC_PUBLIC_PORT|MC_BEDROCK_HOST_PORT) ;;
    *) export -n "$key" ;;
  esac
done < <(compgen -e)
cd /opt/beacon/web
PORT="$WEB_PORT" HOME=/tmp HOSTNAME="${WEB_HOSTNAME:-0.0.0.0}" \
  ADMIN_RPC_URL="http://127.0.0.1:$ADMIN_RPC_PORT" \
  gosu beacon-web node apps/web/server.js &
pids+=("$!")

# The container lives as long as both do: if either exits, stop the other
# (letting admin-rpc save the world) and exit with the first one's status.
status=0
wait -n "${pids[@]}" || status=$?
stop_all
wait "${pids[@]}" 2>/dev/null || true
if (( stopping )); then exit 0; fi
exit "$status"
