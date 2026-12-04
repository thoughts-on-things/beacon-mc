# Dev-only image used by scripts/beacon-dev.sh (`just dev`)
# to run the SQLite migrate + seed INSIDE the compose project instead of on the
# developer's host.
#
# Why: better-sqlite3 ships no prebuilt binary for new Node majors (see the app
# Dockerfiles, which install a C/C++ toolchain to compile it from source), so a
# host on a fresh Node without build tools — notably Windows without MSVC/Python
# — can't produce the native binding, and the host-side seed dies with "Could
# not locate the bindings file". This image carries the toolchain and compiles
# better-sqlite3 for Linux/Node 26, so seeding is host-toolchain-free on every
# platform. Never shipped to production; built only by the beacon-dev project.
FROM node:26-trixie-slim
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Recent node images no longer bundle corepack — install it explicitly.
RUN npm install -g corepack@latest && corepack enable
# Toolchain so better-sqlite3 compiles from source for this Node.
RUN apt-get update && \
    apt-get install -y --no-install-recommends python3 make g++ && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /repo
# Manifests first so the dependency-install layer caches across source edits.
# A subset of workspace package.json files is enough for a frozen install (the
# app Dockerfiles do the same); the apps whose scripts we run are web (seed)
# and admin-rpc (migrate), plus the libs they import.
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/admin-rpc/package.json apps/admin-rpc/package.json
COPY packages/beacon-protocol/package.json packages/beacon-protocol/package.json
COPY packages/minecraft/package.json packages/minecraft/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY scripts/install-hooks.mjs scripts/install-hooks.mjs
RUN --mount=type=cache,id=pnpm,target=/pnpm/store CI=true pnpm install --frozen-lockfile

# Source for the apps whose migrate/seed we run, plus the workspace libs they
# import. node_modules/dist/.next are excluded by .dockerignore. tsx runs the
# scripts straight from TS; @beacon/{protocol,minecraft,shared} resolve through
# their built dist, so build those up front (matching the old host-side step).
# tsconfig.base.json is the root config every package's tsconfig extends.
COPY tsconfig.base.json ./
COPY packages/beacon-protocol ./packages/beacon-protocol
COPY packages/minecraft ./packages/minecraft
COPY packages/shared ./packages/shared
COPY packages/ui ./packages/ui
COPY apps/admin-rpc ./apps/admin-rpc
COPY apps/web ./apps/web
RUN pnpm --filter @thoughts-on-things/beacon-protocol build && pnpm --filter @thoughts-on-things/beacon-minecraft build && pnpm --filter @beacon/shared build

# No CMD: every use is an explicit `docker compose run --rm dev-tools <cmd>`.
