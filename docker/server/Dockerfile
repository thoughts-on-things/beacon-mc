# syntax=docker/dockerfile:1
#
# beacon/server: the whole beacon in one container, for platforms that run a
# single container and offer no Docker socket (Fly.io, Levelrail, Railway,
# Kubernetes, a plain `docker run`). See site/docs/deploy/all-in-one.mdx.
#
# Built FROM the itzg Minecraft image (its Java and /start), with the released
# admin-rpc and web images layered in. admin-rpc runs the server as a child
# process (BEACON_SERVER_HOST=process) instead of a sibling container.
#
#   docker build -f docker/server/Dockerfile --build-arg BEACON_VERSION=0.87.0 .

ARG SERVER_IMAGE=itzg/minecraft-server:java25
ARG BEACON_IMAGE_PREFIX=ghcr.io/thoughts-on-things/beacon
ARG BEACON_VERSION=latest

ARG ADMIN_RPC_IMAGE=${BEACON_IMAGE_PREFIX}/admin-rpc:${BEACON_VERSION}
FROM ${ADMIN_RPC_IMAGE} AS admin-rpc
FROM ${BEACON_IMAGE_PREFIX}/web:${BEACON_VERSION} AS web
FROM node:26-trixie-slim AS node

FROM ${SERVER_IMAGE}
ARG BEACON_VERSION
ARG SERVER_IMAGE

# gosu drops to the server's user; tini reaps and forwards signals as PID 1;
# unzip feeds Vantage's asset cache; ca-certificates lets restic verify TLS;
# libatomic1 is the one library Node needs that the server image lacks.
RUN apt-get update && \
    apt-get install -y --no-install-recommends gosu tini libcap2-bin unzip ca-certificates libatomic1 && \
    rm -rf /var/lib/apt/lists/*

# Node's official build needs only glibc 2.28+ (and libatomic, above), so the
# binary runs on the server image's distro as-is.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
# Only admin-rpc can execute this private Node binary. It needs to spawn
# and signal the game under a different uid. File capabilities disappear on
# exec of normal programs, including the game, health probe and backup tools.
RUN useradd -u 1002 -U -M beacon-web && \
    groupadd -g 1001 beacon-admin && useradd -u 1001 -g minecraft -M -G beacon-admin,beacon-web beacon-admin && \
    install -o root -g beacon-admin -m 0750 /usr/local/bin/node /usr/local/bin/admin-node && \
    setcap cap_setuid,cap_setgid,cap_kill=ep /usr/local/bin/admin-node

COPY --from=admin-rpc --chown=0:0 /app /opt/beacon/admin-rpc
COPY --from=admin-rpc /usr/local/lib/beacon /usr/local/lib/beacon
COPY --from=admin-rpc /usr/local/bin/restic /usr/local/bin/restic
COPY --from=web --chown=0:0 /app /opt/beacon/web
COPY --chmod=0755 minecraft-smart-sleep-entrypoint.sh /beacon/minecraft-smart-sleep-entrypoint.sh
COPY --chmod=0755 docker/server/entrypoint.sh docker/server/register-atlas.mjs /beacon/

# Fail the build, not the first boot, if a native module can't load here.
RUN cd /opt/beacon/admin-rpc/apps/admin-rpc && \
    node -e "new (require('better-sqlite3'))(':memory:').close()" && \
    node --version && restic version >/dev/null

ENV BEACON_VERSION=${BEACON_VERSION} \
    BEACON_GAME_UID=1000 \
    NODE_ENV=production \
    BEACON_SERVER_HOST=process \
    BEACON_SERVER_IMAGE=${SERVER_IMAGE} \
    RCON_HOST=127.0.0.1 \
    RCON_PORT=25575 \
    MINECRAFT_HOST=127.0.0.1 \
    DATA_DIR=/data \
    LOG_FILE=/data/logs/latest.log \
    BEACON_AUTH_ISSUER=https://beacon-mc.io \
    BEACON_ATLAS_URL=https://beacon-mc.io

# Minecraft defaults, matching the Docker install's compose file. Beacon's
# dashboard manages them from here on; set any of them to seed a new world.
ENV TYPE=PAPER \
    MEMORY=2G \
    INIT_MEMORY=1G \
    JVM_XX_OPTS=-XX:G1PeriodicGCInterval=300000 \
    USE_AIKAR_FLAGS=TRUE \
    ONLINE_MODE=TRUE \
    ENABLE_WHITELIST=TRUE \
    ENFORCE_WHITELIST=TRUE \
    ENABLE_QUERY=FALSE \
    ENABLE_RCON=TRUE \
    BROADCAST_RCON_TO_OPS=FALSE \
    PAUSE_WHEN_EMPTY_SECONDS=60 \
    SPAWN_PROTECTION=0

# 3000: the dashboard (put your platform's HTTPS in front of it).
# 25565/tcp: Minecraft. 24454/udp: voice chat. 19132/udp: Bedrock crossplay.
EXPOSE 3000 25565/tcp 24454/udp 19132/udp
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=10s --start-period=2m --retries=5 \
  CMD node -e "Promise.all([fetch('http://127.0.0.1:'+(process.env.ADMIN_RPC_PORT||8080)+'/health'),fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/',{redirect:'manual'})]).then(([a,w])=>process.exit(a.ok&&w.status<500?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--", "/beacon/entrypoint.sh"]
