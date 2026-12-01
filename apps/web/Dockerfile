FROM node:26-trixie-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Recent node images no longer bundle corepack — install it explicitly.
RUN npm install -g corepack@latest && corepack enable
# Toolchain for compiling native modules (better-sqlite3) from source —
# prebuilt binaries lag new Node majors. Builder stages only; the slim
# runtime stage copies the already-compiled .node and stays lean.
RUN apt-get update && \
    apt-get install -y --no-install-recommends python3 make g++ unzip && \
    rm -rf /var/lib/apt/lists/*

# release-please bumps only the root version on release commits. Exclude that
# metadata from Docker dependency/build inputs so unchanged app builds cache.
FROM base AS workspace-manifest
WORKDIR /manifest
COPY package.json ./package.source.json
RUN node -e "const fs=require('node:fs'); const p=JSON.parse(fs.readFileSync('package.source.json','utf8')); delete p.version; fs.writeFileSync('package.json', JSON.stringify(p, null, 2) + '\n'); fs.utimesSync('package.json', 0, 0);"

FROM base AS deps
WORKDIR /repo
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY --from=workspace-manifest /manifest/package.json ./package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/beacon-protocol/package.json packages/beacon-protocol/package.json
COPY packages/minecraft/package.json packages/minecraft/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY scripts/install-hooks.mjs scripts/install-hooks.mjs
RUN --mount=type=cache,id=pnpm,target=/pnpm/store CI=true pnpm install --frozen-lockfile

FROM base AS build
WORKDIR /repo
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY --from=workspace-manifest /manifest/package.json ./package.json
COPY tsconfig.base.json ./
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=deps /repo/apps/web/node_modules ./apps/web/node_modules
COPY --from=deps /repo/packages/beacon-protocol/node_modules ./packages/beacon-protocol/node_modules
COPY --from=deps /repo/packages/minecraft/node_modules ./packages/minecraft/node_modules
COPY --from=deps /repo/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=deps /repo/packages/ui/node_modules ./packages/ui/node_modules
COPY packages/beacon-protocol ./packages/beacon-protocol
COPY packages/minecraft ./packages/minecraft
COPY packages/shared ./packages/shared
COPY packages/ui ./packages/ui
COPY apps/web ./apps/web
COPY scripts ./scripts
RUN pnpm --filter "@beacon/web..." build

FROM node:26-trixie-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
# Reuse the `node` user (uid/gid 1000) from the base image for runtime files.
RUN apt-get update && \
    apt-get install -y --no-install-recommends gosu && \
    rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
COPY apps/web/docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh
EXPOSE 3000
ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["node", "apps/web/server.js"]
