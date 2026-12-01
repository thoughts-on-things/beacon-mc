FROM node:26-trixie-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Recent node images no longer bundle corepack — install it explicitly.
RUN npm install -g corepack@latest && corepack enable
# Toolchain for compiling native modules (better-sqlite3) from source —
# prebuilt binaries lag new Node majors. Builder stages only; the slim
# runtime stage copies the already-compiled .node and stays lean.
RUN apt-get update && \
    apt-get install -y --no-install-recommends python3 make g++ && \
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
COPY apps/admin-rpc/package.json apps/admin-rpc/package.json
COPY packages/beacon-protocol/package.json packages/beacon-protocol/package.json
COPY packages/minecraft/package.json packages/minecraft/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY scripts/install-hooks.mjs scripts/install-hooks.mjs
RUN --mount=type=cache,id=pnpm,target=/pnpm/store CI=true pnpm install --frozen-lockfile

# Separate, prod-only install used by the runtime stage. Keeps dev
# tooling (drizzle-kit, tsx, typescript, @types) out of the final image
# — those are only needed in `deps`/`build`.
FROM base AS prod-deps
WORKDIR /repo
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY --from=workspace-manifest /manifest/package.json ./package.json
COPY apps/admin-rpc/package.json apps/admin-rpc/package.json
COPY packages/beacon-protocol/package.json packages/beacon-protocol/package.json
COPY packages/minecraft/package.json packages/minecraft/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY scripts/install-hooks.mjs scripts/install-hooks.mjs
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    CI=true pnpm install --frozen-lockfile --prod --filter "@beacon/admin-rpc..."

FROM base AS build
WORKDIR /repo
# Workspace root files so pnpm (pinned via packageManager) recognizes the
# workspace and finds the lockfile during the build step.
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY --from=workspace-manifest /manifest/package.json ./package.json
COPY tsconfig.base.json ./
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=deps /repo/apps/admin-rpc/node_modules ./apps/admin-rpc/node_modules
COPY --from=deps /repo/packages/beacon-protocol/node_modules ./packages/beacon-protocol/node_modules
COPY --from=deps /repo/packages/minecraft/node_modules ./packages/minecraft/node_modules
COPY --from=deps /repo/packages/shared/node_modules ./packages/shared/node_modules
COPY packages/beacon-protocol ./packages/beacon-protocol
COPY packages/minecraft ./packages/minecraft
COPY packages/shared ./packages/shared
COPY apps/admin-rpc ./apps/admin-rpc
COPY scripts ./scripts
RUN pnpm --filter "@beacon/admin-rpc..." build
# Install the pinned public Vantage release for the image architecture. This
# is required: a renderer shipped by Beacon must work without a private token,
# bind mount, or operator-managed binary.
RUN apt-get update && \
    apt-get install -y --no-install-recommends curl ca-certificates && \
    rm -rf /var/lib/apt/lists/* && \
    VANTAGE_VERSION="$(cat scripts/vantage-version.txt)" && \
    case "$(dpkg --print-architecture)" in \
      amd64) VANTAGE_ARCH=x86_64 ;; \
      arm64) VANTAGE_ARCH=aarch64 ;; \
      *) echo "unsupported Vantage architecture: $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac && \
    VANTAGE_SHA256="$(awk -v arch="$VANTAGE_ARCH" '$1 == arch { print $2 }' scripts/vantage-sha256.txt)" && \
    test -n "$VANTAGE_SHA256" && \
    curl -fsSL -o /tmp/vantage.tar.gz \
      "https://github.com/thoughts-on-things/vantage-mc/releases/download/v${VANTAGE_VERSION}/vantage-${VANTAGE_ARCH}-linux.tar.gz" && \
    echo "$VANTAGE_SHA256  /tmp/vantage.tar.gz" | sha256sum -c - && \
    tar -xzf /tmp/vantage.tar.gz -C /usr/local/bin && \
    rm /tmp/vantage.tar.gz && \
    chmod 0755 /usr/local/bin/vantage && \
    printf '%s\n' "$VANTAGE_VERSION" > /usr/local/bin/.version && \
    /usr/local/bin/vantage --help >/dev/null

# Vendor the restic binary — the dedup/incremental backup engine. Pinned in
# scripts/restic-version.txt for reproducibility; decompressed and made
# executable here so the runtime stage just copies the binary. Arch-aware so
# amd64 and arm64 hosts both build. restic's repository format is stable across
# minor versions, so this need not stay in lockstep with anything else.
RUN apt-get update && \
    apt-get install -y --no-install-recommends curl bzip2 ca-certificates && \
    rm -rf /var/lib/apt/lists/* && \
    RV="$(cat scripts/restic-version.txt)" && \
    ARCH="$(dpkg --print-architecture)" && \
    curl -fsSL -o /tmp/restic.bz2 \
      "https://github.com/restic/restic/releases/download/v${RV}/restic_${RV}_linux_${ARCH}.bz2" && \
    bunzip2 /tmp/restic.bz2 && \
    install -m 0755 /tmp/restic /usr/local/bin/restic && \
    rm -f /tmp/restic && \
    /usr/local/bin/restic version

FROM node:26-trixie-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
# Reuse the `node` user (uid/gid 1000) baked into the official image. Matches
# itzg/minecraft-server's runtime UID so files written to ./data by either
# container are readable by the other without shared-group dances.
#
# `ca-certificates` is required at runtime, not just at build time: the
# Go-based restic binary verifies S3/R2 TLS against the system trust store
# (/etc/ssl/certs/ca-certificates.crt), which node:*-slim purges after using
# it to fetch Node. Without it, `restic init`/`copy` to an https object store
# fails with "x509: certificate signed by unknown authority", while the
# Node-side S3 client keeps working (Node bundles its own CA roots) — so the
# manifest upload succeeds and only the restic copy breaks. See backup-engine.ts.
# `unzip` extracts the Minecraft client-asset slice the Vantage renderer
# reads (vantage-assets.ts) — a tiny add that keeps asset provisioning
# dependency-free in Node.
RUN apt-get update && \
    apt-get install -y --no-install-recommends gosu ca-certificates unzip && \
    rm -rf /var/lib/apt/lists/*

COPY --from=prod-deps --chown=node:node /repo/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /repo/apps/admin-rpc/node_modules ./apps/admin-rpc/node_modules
COPY --from=prod-deps --chown=node:node /repo/packages/beacon-protocol/node_modules ./packages/beacon-protocol/node_modules
COPY --from=prod-deps --chown=node:node /repo/packages/minecraft/node_modules ./packages/minecraft/node_modules
COPY --from=prod-deps --chown=node:node /repo/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=build --chown=node:node /repo/apps/admin-rpc/dist ./apps/admin-rpc/dist
COPY --from=build --chown=node:node /repo/apps/admin-rpc/package.json ./apps/admin-rpc/package.json
COPY --from=build --chown=node:node /repo/packages/beacon-protocol ./packages/beacon-protocol
COPY --from=build --chown=node:node /repo/packages/minecraft ./packages/minecraft
COPY --from=build --chown=node:node /repo/packages/shared ./packages/shared
# Bootstrap Vantage generator. Runtime provisioning follows verified upstream
# stable releases and retains this image copy as an offline first-boot fallback.
RUN mkdir -p /usr/local/lib/beacon
COPY --from=build /usr/local/bin/vantage /usr/local/lib/beacon/vantage
COPY --from=build /usr/local/bin/.version /usr/local/lib/beacon/.version
# restic binary for the dedup/incremental backup engine (see backup-engine.ts).
COPY --from=build /usr/local/bin/restic /usr/local/bin/restic
COPY apps/admin-rpc/docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh
EXPOSE 8080
ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["node", "apps/admin-rpc/dist/index.js"]
