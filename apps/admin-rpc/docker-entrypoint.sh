#!/bin/sh
# Named volumes come up root-owned on first creation. We run as the `node`
# user (uid 1000), the same UID itzg/minecraft-server uses, so that files
# under /mc-data (the shared world dir) are readable both ways. Idempotent.
set -e
mkdir -p /data
chown -R node:node /data

MAP_OUTPUT_DIR="${MAP_OUTPUT_DIR:-/map-output}"
mkdir -p "$MAP_OUTPUT_DIR"
chown node:node "$MAP_OUTPUT_DIR"

# Vantage's client-asset cache, binary home, and the live sidecar's
# on-demand tile cache live under root-owned /var/lib/beacon — pre-create
# them as root before dropping to `node`.
VANTAGE_ASSETS_DIR="${VANTAGE_ASSETS_DIR:-/var/lib/beacon/vantage-assets}"
VANTAGE_HOME="${VANTAGE_HOME:-/var/lib/beacon/vantage}"
VANTAGE_SERVER_CACHE_DIR="${VANTAGE_SERVER_CACHE_DIR:-/var/lib/beacon/vantage-server-cache}"
mkdir -p "$VANTAGE_ASSETS_DIR" "$VANTAGE_HOME" "$VANTAGE_SERVER_CACHE_DIR"
chown -R node:node "$VANTAGE_ASSETS_DIR" "$VANTAGE_HOME"
chown node:node "$VANTAGE_SERVER_CACHE_DIR"

# Host bind mounts can be created by the macOS/Linux host user with mode 0755.
# admin-rpc drops to uid 1000 before running tar, so make the mounted backup
# directory writable up front instead of letting backup operations fail later.
if [ -n "${BACKUPS_DIR:-}" ]; then
  mkdir -p "$BACKUPS_DIR"
  chown node:node "$BACKUPS_DIR" 2>/dev/null || chmod 0775 "$BACKUPS_DIR" 2>/dev/null || true
fi

# Grant `node` access to the host docker socket. The bind-mounted
# /var/run/docker.sock is usually owned by root:docker on Linux and root:root
# on Docker Desktop. The host's socket GID isn't known at image-build time, so
# read it at runtime and ensure `node` is in that group. Without this, every
# docker.inspect/recreate path degrades with EACCES.
if [ -S /var/run/docker.sock ]; then
  SOCK_GID="$(stat -c '%g' /var/run/docker.sock)"
  if [ -n "$SOCK_GID" ]; then
    if ! getent group "$SOCK_GID" >/dev/null 2>&1; then
      groupadd -g "$SOCK_GID" docker-host >/dev/null 2>&1 || \
        addgroup --gid "$SOCK_GID" docker-host >/dev/null 2>&1 || true
    fi
    GRP_NAME="$(getent group "$SOCK_GID" | cut -d: -f1)"
    if [ -n "$GRP_NAME" ]; then
      id -nG node | tr ' ' '\n' | grep -qx "$GRP_NAME" || \
        usermod -aG "$GRP_NAME" node >/dev/null 2>&1 || \
        adduser node "$GRP_NAME" >/dev/null 2>&1 || true
    fi
  fi
fi

exec gosu node "$@"
