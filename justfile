# Local dev and internal diagnostics for Beacon.
#
# Operators don't run these — they use the `beacon` CLI. These targets exist
# for working *on* Beacon: booting the web app, iterating on admin-rpc, and
# poking at a developer compose stack.
#
# Install just: https://just.systems  (`brew install just` or `cargo install just`).
# List recipes: `just`  or  `just --list`

# Auto-load .env for diagnostics that shell into the dev compose stack.
# Falls back silently if .env is missing — recipes that don't need it
# (typecheck, cli) still work fine.
set dotenv-load := true

# The Atlas the launcher talks to in development. Defaults to the public Atlas;
# point it at a local one with BEACON_DEV_ATLAS_URL=http://localhost:3100.
atlas_url := env("BEACON_DEV_ATLAS_URL", "https://beacon-mc.io")

# Default recipe (running `just` with no args) prints the recipe list.
_default:
    @just --list --unsorted

# Install pnpm workspace deps.
install:
    pnpm install

# Local dev stack from source: Minecraft + admin-rpc + web (:3000), seeded with debug personas. `just down` for a clean slate.
dev:
    @scripts/beacon-dev.sh

# Run the Beacon Launcher desktop app natively on this platform (needs the Rust toolchain). Compiles the Rust shell on first run.
# NOTE: a `tauri dev` binary can't receive `beacon://` deep links on macOS (the
# scheme is only registered from an installed .app bundle). Use this for UI
# iteration; use `just launcher-app` to test the real "click Play" flow.
launcher:
    @VITE_ATLAS_URL={{atlas_url}} pnpm --filter @beacon/launcher tauri:dev

# Beacon Launcher frontend only, in a browser on :1420 — no Rust required. Fast UI iteration.
launcher-web:
    @VITE_ATLAS_URL={{atlas_url}} pnpm --filter @beacon/launcher dev

# Build + install the launcher bundle so it registers the `beacon://` scheme,
# then the web "Play in Beacon" button opens it end-to-end. Debug profile (no
# notarization) so it's quicker than a release build. Re-run after launcher
# changes (the bundle ships its own built frontend — no HMR).
launcher-app:
    # The bundle resolves @beacon/{protocol,shared,launch} from their dist/ (not
    # src), and tauri's beforeBuildCommand only builds the launcher frontend — so
    # build those deps first, or the bundle ships a stale dist (e.g. a missing new
    # export surfaces as an opaque runtime TypeError, not a clean error).
    @pnpm --filter @thoughts-on-things/beacon-protocol build
    @pnpm --filter @thoughts-on-things/beacon-minecraft build
    @pnpm --filter @beacon/shared build
    @pnpm --filter @beacon/launch build
    @VITE_ATLAS_URL={{atlas_url}} pnpm --filter @beacon/launcher tauri build --debug
    @echo "Installing to /Applications so LaunchServices registers beacon://…"
    @rm -rf "/Applications/Beacon Launcher.app"
    @cp -R "apps/launcher/src-tauri/target/debug/bundle/macos/Beacon Launcher.app" /Applications/
    @open "/Applications/Beacon Launcher.app"
    @echo "Installed. Open a shared loadout's /i/<id> page and click Play in Beacon."

# Tear down the dev stack: containers, volumes, and .beacon-dev state.
down:
    @scripts/beacon-dev.sh down

# Tail dev-stack logs; pass service name(s) to scope, e.g. `just logs web admin-rpc`.
logs *args:
    @scripts/beacon-dev.sh logs {{args}}

# Typecheck every workspace package.
typecheck:
    pnpm -r typecheck

# Trailing args are forwarded to the binary, e.g.
#   just beacon --help
#   just beacon status --dir /tmp/beacon

# Build @beacon/cli, then run the `beacon` binary.
beacon *args:
    @pnpm --filter @beacon/cli build
    @node packages/cli/dist/index.js {{args}}
