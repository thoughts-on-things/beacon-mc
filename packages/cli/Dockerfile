# Beacon CLI image. Two uses:
#  1. the one-shot UPGRADE HELPER that admin-rpc spawns for web-triggered
#     self-upgrades (it runs `beacon upgrade` against the bind-mounted project
#     dir + docker socket and OUTLIVES the stack recreate), and
#  2. a runnable CLI image for anyone who'd rather not install the tarball.
#
# It bundles the Docker CLI + compose plugin so `docker compose` works against
# the host daemon over the mounted /var/run/docker.sock.
FROM node:26-trixie-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN npm install -g corepack@latest && corepack enable

FROM base AS build
WORKDIR /repo
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY package.json ./package.json
COPY packages/cli/package.json packages/cli/package.json
COPY packages/minecraft/package.json packages/minecraft/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY scripts/install-hooks.mjs scripts/install-hooks.mjs
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    CI=true pnpm install --frozen-lockfile --filter "@beacon/cli..."
COPY tsconfig.base.json ./
COPY packages/minecraft ./packages/minecraft
COPY packages/shared ./packages/shared
COPY packages/cli ./packages/cli
RUN pnpm --filter "@beacon/cli..." build

# Prod-only deps for the runtime image (drops tsx/typescript/@types).
#
# node-linker=hoisted produces a single FLAT node_modules with no symlinks (the
# npm/yarn-classic layout) instead of pnpm's default symlinked store. The host
# install extracts this tree with `docker cp` (see install.sh / install.ps1);
# recreating symlinks on Windows NTFS needs Admin/Developer Mode, so a flat tree
# is what makes the Windows install work. Resolution from packages/cli/dist still
# walks up to /repo/node_modules, so a hoisted layout is functionally identical.
FROM base AS prod-deps
WORKDIR /repo
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY package.json ./package.json
COPY packages/cli/package.json packages/cli/package.json
COPY packages/minecraft/package.json packages/minecraft/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY scripts/install-hooks.mjs scripts/install-hooks.mjs
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    CI=true pnpm install --frozen-lockfile --prod --node-linker=hoisted --filter "@beacon/cli..."

FROM node:26-trixie-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Docker CLI + compose plugin from the official image so the helper can drive
# `docker compose` against the bind-mounted host socket without an apt repo.
COPY --from=docker:27-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker:27-cli /usr/local/libexec/docker/cli-plugins/docker-compose \
     /usr/local/libexec/docker/cli-plugins/docker-compose

# Hoisted layout: every prod dependency lives in the flat /repo/node_modules,
# so the package-local node_modules no longer needs copying. Resolution from
# /app/packages/cli/dist walks up to /app/node_modules.
COPY --from=prod-deps /repo/node_modules ./node_modules
# Drop every .bin dir (top-level and the few nested ones hoisting can't merge) —
# the only symlinks left in a hoisted tree. The CLI runs `node dist/index.js` and
# never invokes them, but they'd be the one thing a Windows `docker cp` couldn't
# recreate without elevated privileges. Removing them makes the extracted /app
# tree fully symlink-free on every host.
RUN find ./node_modules -name .bin -type d -prune -exec rm -rf {} +
COPY --from=build /repo/packages/minecraft/dist ./node_modules/@thoughts-on-things/beacon-minecraft/dist
COPY --from=build /repo/packages/shared/dist ./node_modules/@beacon/shared/dist
COPY --from=build /repo/packages/minecraft/package.json ./node_modules/@thoughts-on-things/beacon-minecraft/package.json
COPY --from=build /repo/packages/shared/package.json ./node_modules/@beacon/shared/package.json
COPY --from=build /repo/packages/cli/dist ./packages/cli/dist
COPY --from=build /repo/packages/cli/templates ./packages/cli/templates
COPY --from=build /repo/packages/cli/package.json ./packages/cli/package.json
# install.sh / install.ps1 ship in the image so a host install extracted from it
# — and the CLI's own self-update, which runs the bundled installer for the host
# platform — can find them.
COPY --from=build /repo/packages/cli/install.sh ./packages/cli/install.sh
COPY --from=build /repo/packages/cli/install.ps1 ./packages/cli/install.ps1
COPY packages/cli/docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh
ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["--help"]
