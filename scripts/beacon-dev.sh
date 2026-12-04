#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
state_dir="${BEACON_DEV_STATE_DIR:-$repo_root/.beacon-dev}"
web_port="${BEACON_DEV_WEB_PORT:-3000}"
# Where a local Atlas would listen. The open stack never starts one itself; a
# hooks file (BEACON_DEV_HOOKS, below) can bring one up on this port.
atlas_port="${BEACON_DEV_ATLAS_PORT:-3100}"
app_url="${BEACON_DEV_APP_URL:-http://localhost:$web_port}"
wait_seconds="${BEACON_DEV_WAIT_SECONDS:-420}"
mc_memory="${BEACON_DEV_MC_MEMORY:-2G}"
# Fabric 26.3 matches the dev seed's active loadout (apps/web seed-beacon-dev
# `lo-dev-default`). With loadouts as the source of truth, the active loadout is
# the dev server's *desired state* — they must agree, or the first config edit
# would re-apply the loadout's version/loader over a mismatched container (a
# surprise downgrade/loader switch). Fabric also keeps the launcher Play target
# valid (the launcher resolves Fabric/Quilt). Change both together.
mc_version="${BEACON_DEV_MC_VERSION:-26.3}"
project_name="${BEACON_DEV_PROJECT:-beacon-dev}"
# Optional extension point. BEACON_DEV_HOOKS names a bash file that this script
# sources after its defaults are set. It can append compose files to
# `compose`, extra services to `extra_services`, and define any of these
# functions, each called at the matching step of `up`:
#
#   dev_hook_env       append settings to the generated $state_dir/.env
#   dev_hook_seed      migrate + seed extra databases (after the beacon seed)
#   dev_hook_wait      wait for extra services to become healthy
#   dev_hook_summary   print extra lines in the "ready" banner
#
# Setting BEACON_DEV_ATLAS=1 tells the seed that a local Atlas is present, so
# the seeded listing starts enabled. Nothing in this repository starts an
# Atlas; a hooks file that provides one sets it.
hooks_file="${BEACON_DEV_HOOKS:-}"
with_atlas="${BEACON_DEV_ATLAS:-0}"
extra_services=()
action="${1:-up}"
if [[ $# -gt 0 ]]; then
  shift
fi

compose=(
  docker compose
  -p "$project_name"
  --env-file "$state_dir/.env"
  -f "$repo_root/docker-compose.yml"
  -f "$repo_root/docker-compose.beacon-dev.yml"
)

secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$1"
  else
    node -e "console.log(require('node:crypto').randomBytes(Number(process.argv[1])).toString('hex'))" "$1"
  fi
}

load_state_env() {
  if [[ ! -f "$state_dir/.env" ]]; then
    return 0
  fi
  # `just` dotenv-load exports the repo .env before invoking this script.
  # Compose gives shell env precedence over --env-file, so re-export the
  # generated dev env before every compose call.
  set -a
  # shellcheck disable=SC1090
  source "$state_dir/.env"
  set +a
}

write_env() {
  mkdir -p "$state_dir"
  cat > "$state_dir/.env" <<EOF
MC_RCON_PASSWORD=$(secret 24)
ADMIN_RPC_TOKEN=$(secret 32)
BEACON_SESSION_SECRET=$(secret 32)
BEACON_DEBUG_MENU=1

# Minecraft login is brokered by an Atlas. These point at a local Atlas on
# :$atlas_port with the dev relying-party credentials. Without one, sign in
# through the debug menu's seeded personas instead.
BEACON_AUTH_ISSUER=http://localhost:$atlas_port
BEACON_AUTH_CLIENT_ID=dev-beacon-client
BEACON_AUTH_CLIENT_SECRET=dev-beacon-secret

# No ingress proxy in beacon-dev; web is published directly on localhost, so
# the tailscale/caddy ingress profiles stay off.
COMPOSE_PROFILES=
PUBLIC_APP_URL=$app_url
BOOTSTRAP_ADMIN_USERNAME=admin

TS_AUTHKEY=
TS_HOSTNAME=beacon-dev
TS_EXTRA_ARGS=--accept-routes=false
BEACON_DOMAIN=

MC_VERSION=$mc_version
MC_IMAGE=itzg/minecraft-server:java25
MC_PUBLIC_HOST=localhost
MC_PUBLIC_PORT=25565
MC_TYPE=FABRIC
MC_MEMORY=$mc_memory
MC_WHITELIST=
MC_OPS=
MC_DIFFICULTY=normal
MC_MODE=survival
MC_MOTD=Beacon_Dev
MC_MAX_PLAYERS=20
MC_VIEW_DISTANCE=6
MC_SIMULATION_DISTANCE=6
MC_SPAWN_PROTECTION=0
MC_MODRINTH_PROJECTS=
TZ=${TZ:-UTC}

BEACON_VERSION=local
# Browser-facing Atlas URL (the "View on Atlas" link + listing display).
BEACON_ATLAS_URL=http://localhost:$atlas_port
BEACON_DEV_STATE_DIR=$state_dir
BEACON_DEV_WEB_PORT=$web_port
EOF
  if declare -F dev_hook_env >/dev/null; then
    dev_hook_env >> "$state_dir/.env"
  fi
  load_state_env
}

ensure_env_file() {
  if [[ ! -f "$state_dir/.env" ]] || ! grep -q '^MC_IMAGE=' "$state_dir/.env"; then
    write_env
  else
    load_state_env
  fi
}

stop_and_nuke() {
  mkdir -p "$state_dir"
  ensure_env_file

  echo "Stopping existing Beacon dev stack and removing its named volumes..."
  "${compose[@]}" down -v --remove-orphans || true

  echo "Removing fixed-name Beacon containers if they exist..."
  docker rm -fv \
    minecraft \
    mc-admin-rpc \
    mc-web \
    mc-tailscale \
    beacon-caddy \
    >/dev/null 2>&1 || true

  echo "Removing known Beacon named volumes..."
  volumes=()
  for suffix in web-data map-output vantage-data tailscale-state caddy-data caddy-config; do
    volumes+=(
      "$suffix"
      "${project_name}_$suffix"
      "beacon_$suffix"
      "minecraft-server_$suffix"
    )
  done
  docker volume rm "${volumes[@]}" >/dev/null 2>&1 || true

  echo "Nuking Beacon dev state directory..."
  rm -rf "$state_dir"
}

wait_for_container_health() {
  local name="$1"
  local label="$2"
  local started
  started="$(date +%s)"
  printf "Waiting for %s" "$label"
  while true; do
    local status
    status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$name" 2>/dev/null || true)"
    if [[ "$status" == "healthy" || "$status" == "running" ]]; then
      printf " ok\n"
      return 0
    fi
    if (( $(date +%s) - started >= wait_seconds )); then
      printf " failed (%s)\n" "${status:-missing}"
      return 1
    fi
    printf "."
    sleep 3
  done
}

wait_for_http() {
  local url="$1"
  local started
  started="$(date +%s)"
  printf "Waiting for %s" "$url"
  while true; do
    local code
    code="$(curl -ksS -o /dev/null -w '%{http_code}' "$url" 2>/dev/null || true)"
    if [[ "$code" =~ ^(200|30[1278])$ ]]; then
      printf " ok\n"
      return 0
    fi
    if (( $(date +%s) - started >= wait_seconds )); then
      printf " failed (HTTP %s)\n" "${code:-000}"
      return 1
    fi
    printf "."
    sleep 2
  done
}

wait_for_vantage_output() {
  local started
  started="$(date +%s)"
  printf "Waiting for Vantage output"
  while true; do
    if docker exec mc-admin-rpc node -e '
      const fs = require("node:fs");

      // The two modes leave completely different evidence, and both survive a
      // switch: `.beacon-dev/` state persists across runs, so a stack that
      // rendered in scheduled mode keeps its `manifest.json` forever after
      // moving to live. Accepting whichever artifact happens to exist would
      // announce readiness off the mode the stack is no longer in — and in
      // live mode that means opening the app while the sidecar is still
      // starting or crash-looping. Ask admin-rpc which mode is active first,
      // then accept only the evidence that mode actually produces.
      const scheduledReady = () => {
        try {
          const root = "/map-output/vantage";
          return fs
            .readdirSync(root, { withFileTypes: true })
            .some((entry) => entry.isDirectory() && fs.existsSync(`${root}/${entry.name}/manifest.json`));
        } catch {
          return false;
        }
      };

      const parsed = Number(process.env.VANTAGE_SERVER_PORT);
      const vantagePort = Number.isInteger(parsed) && parsed > 0 ? parsed : 8268;
      // Every fetch here is bounded: without a timeout a listener that accepts
      // and then stalls would block this `docker exec` forever, and the outer
      // wait loop would never get to run its own deadline.
      const get = (url) => fetch(url, { signal: AbortSignal.timeout(5000) });

      get(`http://127.0.0.1:${process.env.PORT || 8080}/health`)
        .then((response) => (response.ok ? response.json() : null))
        .then((health) => {
          if (health?.map?.mode !== "live") return scheduledReady();
          return get(`http://127.0.0.1:${vantagePort}/v1/worlds/default/manifest.json`)
            // A bearer challenge proves the live sidecar is listening without
            // leaking its per-boot token into this development health check.
            .then((response) => response.status === 401)
            .catch(() => false);
        })
        .then((ready) => process.exit(ready ? 0 : 1))
        .catch(() => process.exit(1));
    ' >/dev/null 2>&1; then
      printf " ok\n"
      return 0
    fi
    if (( $(date +%s) - started >= wait_seconds )); then
      printf " failed\n"
      "${compose[@]}" logs --no-color --tail 120 admin-rpc || true
      return 1
    fi
    printf "."
    sleep 3
  done
}

open_url() {
  local url="$1"
  if [[ "${BEACON_DEV_OPEN:-1}" == "0" ]]; then
    return 0
  fi
  if [[ "$OSTYPE" == darwin* ]]; then
    open "$url"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 || true
  else
    echo "Open $url"
  fi
}

print_claim_url() {
  local logs claim
  logs="$("${compose[@]}" logs --no-color --tail 200 admin-rpc 2>/dev/null || true)"
  claim="$(printf "%s\n" "$logs" | grep -Eo '(/claim\?token=[A-Za-z0-9_-]+|https?://[^[:space:]]+/claim\?token=[A-Za-z0-9_-]+)' | tail -1 || true)"
  if [[ -n "$claim" && "$claim" == /* ]]; then
    claim="$app_url$claim"
  fi
  if [[ -n "$claim" ]]; then
    echo "Claim admin: $claim"
  fi
}

print_auth_status() {
  if [[ "$with_atlas" == "1" ]]; then
    echo "Web auth: Minecraft login via the local Atlas, or the debug menu's seeded personas"
  else
    echo "Web auth: sign in as a seeded persona from the debug menu"
  fi
}

# Migrate + seed the bind-mounted SQLite BEFORE any Beacon process opens it.
# Doing this with admin-rpc already running races the seed against admin-rpc's
# background writers on the same DB (even under WAL — the seed's first persona
# was being half-rolled-back); pre-seeding sidesteps it: admin-rpc opens a DB
# already in its final state.
#
# The work runs INSIDE the compose project (the `dev-tools` image), not on the
# host: better-sqlite3 has no prebuilt for new Node majors, so a host without a
# C/C++ toolchain (notably Windows without MSVC/Python) can't build the native
# binding and the seed dies with "Could not locate the bindings file". The
# container has the toolchain and compiles it for Linux/Node 26. Set
# BEACON_DEV_HOST_SEED=1 to force the legacy host-side path (faster when the
# host already has a working better-sqlite3 build).
migrate_and_seed() {
  if [[ "${BEACON_DEV_HOST_SEED:-0}" == "1" ]]; then
    migrate_and_seed_host
  else
    migrate_and_seed_container
  fi
  if declare -F dev_hook_seed >/dev/null; then
    dev_hook_seed
  fi
}

migrate_and_seed_container() {
  echo "Building dev-tools image (host-free migrate + seed)..."
  "${compose[@]}" build dev-tools

  local run=("${compose[@]}" run --rm --no-deps)

  # DB_PATH / BEACON_DEBUG_MENU come from the dev-tools service
  # `environment:` (docker-compose.beacon-dev.yml): passing the leading-slash
  # paths as `-e` flags here gets them mangled by Git Bash/MSYS on Windows
  # (`/web-data/...` -> `C:/Program Files/Git/web-data/...`). Only slash-free,
  # run-specific vars are passed per-invocation below.
  echo "Migrating beacon-dev sqlite..."
  "${run[@]}" dev-tools pnpm --filter @beacon/admin-rpc db:migrate

  # `BEACON_DEV_ATLAS` drives the seeded listing's `enabled` flag: with a local
  # Atlas the listing starts enabled (the homepage hero lights up); without one
  # admins get the "list on the Atlas" invite banner instead.
  # BEACON_SESSION_SECRET (used to hash the seeded invite codes) rides along
  # from the sourced .env; like the other vars here it has no leading slash, so
  # it's safe to pass as `-e` (unlike the container paths — see above).
  echo "Seeding beacon-dev personas + fixtures..."
  "${run[@]}" \
    -e BEACON_DEV_ATLAS="$with_atlas" \
    -e BEACON_SESSION_SECRET="$BEACON_SESSION_SECRET" \
    dev-tools pnpm --filter @beacon/web dev:seed
}

# Legacy host-side path (BEACON_DEV_HOST_SEED=1). Requires a working
# better-sqlite3 build for the host Node — see migrate_and_seed's note.
migrate_and_seed_host() {
  echo "Building protocol + minecraft + shared (for the host-side migrate + seed)..."
  pnpm --filter @thoughts-on-things/beacon-protocol build >/dev/null
  pnpm --filter @thoughts-on-things/beacon-minecraft build >/dev/null
  pnpm --filter @beacon/shared build >/dev/null

  echo "Migrating beacon-dev sqlite..."
  DB_PATH="$state_dir/web-data/db.sqlite" \
    pnpm --filter @beacon/admin-rpc db:migrate

  echo "Seeding beacon-dev personas + fixtures..."
  DB_PATH="$state_dir/web-data/db.sqlite" \
  BEACON_DEBUG_MENU=1 \
  BEACON_DEV_ATLAS="$with_atlas" \
    pnpm --filter @beacon/web dev:seed
}

if [[ -n "$hooks_file" ]]; then
  # shellcheck disable=SC1090
  source "$hooks_file"
fi

cd "$repo_root"

case "$action" in
  up | start)
    # Idempotent + fast by default. `compose up -d --build` rebuilds only
    # what's changed (Docker layer cache) and recreates containers only
    # when the image actually differs. World data, snapshots, and the
    # SQLite all live under $state_dir/ and persist across runs — a
    # cold first run takes ~3-5 min; subsequent runs are ~10-30s.
    #
    # When you really do want a clean slate (broken state, dep churn,
    # version bump): `just down` wipes everything, then `just dev` rebuilds
    # from scratch.
    mkdir -p "$state_dir/data" "$state_dir/backups" "$state_dir/web-data"
    ensure_env_file

    echo "Bringing up Beacon dev stack from local sources..."
    # Phase 1: host-side migrate + seed against the bind-mounted SQLite
    # *before* any Beacon process opens it. Avoids racing admin-rpc's
    # ingest/scheduler/publisher writers with better-auth's signUp.
    migrate_and_seed

    # Phase 2: containers can now boot against a DB in its final state.
    "${compose[@]}" up -d --build minecraft admin-rpc web ${extra_services[@]+"${extra_services[@]}"}

    wait_for_container_health minecraft "Minecraft"
    wait_for_container_health mc-admin-rpc "admin-rpc"
    if declare -F dev_hook_wait >/dev/null; then
      dev_hook_wait
    fi
    wait_for_vantage_output
    wait_for_http "$app_url/"

    echo
    echo "Beacon dev stack ready: $app_url"
    if declare -F dev_hook_summary >/dev/null; then
      dev_hook_summary
    fi
    print_auth_status
    echo "State: $state_dir"
    echo "Reset: just down  ·  Logs: just logs -f  (or: just logs web)"
    open_url "$app_url"
    ;;
  down | stop | destroy)
    echo "Destroying Beacon dev stack in $state_dir"
    stop_and_nuke
    echo "Beacon dev stack destroyed."
    ;;
  logs)
    if [[ ! -f "$state_dir/.env" ]]; then
      echo "Beacon dev env not found at $state_dir/.env. Run 'just dev' first." >&2
      exit 1
    fi
    ensure_env_file
    if [[ $# -eq 0 ]]; then
      set -- -f
    fi
    "${compose[@]}" logs "$@"
    ;;
  *)
    echo "Usage: scripts/beacon-dev.sh [up|down|logs [docker-compose-logs-args...]]" >&2
    exit 2
    ;;
esac
