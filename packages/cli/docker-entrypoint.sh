#!/bin/sh
set -e

# Beacon's images are anonymous-pull by default — served from Beacon's own
# registry (registry.beacon-mc.io; override with BEACON_IMAGE_REGISTRY, e.g.
# ghcr.io) — so no login is needed for the normal path. Credentials are only for
# private forks / pinned private images: GH_TOKEN authenticates GHCR;
# BEACON_REGISTRY_USERNAME + BEACON_REGISTRY_PASSWORD authenticate a custom
# registry. Both are non-fatal so `docker compose pull` still runs when anonymous
# pulls are allowed.
registry="${BEACON_IMAGE_REGISTRY:-registry.beacon-mc.io}"
if [ -n "${GH_TOKEN:-}" ]; then
  echo "$GH_TOKEN" | docker login ghcr.io -u x-access-token --password-stdin >/dev/null 2>&1 \
    || echo "warning: docker login ghcr.io failed; private image pulls may fail" >&2
fi
if [ -n "${BEACON_REGISTRY_USERNAME:-}" ] && [ -n "${BEACON_REGISTRY_PASSWORD:-}" ] && [ "$registry" != "ghcr.io" ]; then
  echo "$BEACON_REGISTRY_PASSWORD" | docker login "$registry" -u "$BEACON_REGISTRY_USERNAME" --password-stdin >/dev/null 2>&1 \
    || echo "warning: docker login $registry failed; private image pulls may fail" >&2
fi

exec node /app/packages/cli/dist/index.js "$@"
