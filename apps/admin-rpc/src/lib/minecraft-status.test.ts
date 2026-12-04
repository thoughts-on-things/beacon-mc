import assert from "node:assert/strict";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { ServerListPingResult } from "@thoughts-on-things/beacon-minecraft/server-list-ping";
import {
  computeLocalStatus,
  descriptionToText,
  parseListReply,
  queryMinecraftStatus,
} from "./minecraft-status.js";
import { resetSmartSleepInference } from "./smart-sleep.js";

const REACHABLE_PING: ServerListPingResult = {
  reachable: true,
  latencyMs: 12,
  version: { name: "Paper 26.1.2", protocol: 769 },
  motd: "Private Server",
  players: { online: 1, max: 20, sample: [{ id: "uuid", name: "DevAdmin" }] },
  error: null,
};

const UNREACHABLE_PING: ServerListPingResult = {
  reachable: false,
  latencyMs: null,
  version: { name: null, protocol: null },
  motd: null,
  players: { online: null, max: null, sample: [] },
  error: "connect ECONNREFUSED",
};

const throws = () => Promise.reject(new Error("should not be called"));

test("descriptionToText flattens Minecraft text components", () => {
  assert.equal(
    descriptionToText({
      text: "A ",
      extra: [{ text: "private " }, { text: "world" }],
    }),
    "A private world",
  );
});

test("queryMinecraftStatus parses a server-list ping response", async () => {
  const server = net.createServer((socket) => {
    socket.once("data", () => {
      const payload = JSON.stringify({
        version: { name: "Paper 1.21.4", protocol: 769 },
        players: {
          online: 2,
          max: 20,
          sample: [{ id: "uuid", name: "DevAdmin" }],
        },
        description: { text: "Private Server" },
      });
      socket.write(framePacket(Buffer.concat([writeVarInt(0), writeString(payload)])));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;

  try {
    const status = await queryMinecraftStatus({
      host: "127.0.0.1",
      port: address.port,
      timeoutMs: 500,
    });
    assert.equal(status.status, "online");
    assert.equal(status.version.name, "Paper 1.21.4");
    assert.equal(status.players.online, 2);
    assert.equal(status.players.max, 20);
    assert.equal(status.players.sample[0]?.name, "DevAdmin");
    assert.equal(status.motd, "Private Server");
    assert.equal(status.error, null);
    assert.equal(typeof status.latencyMs, "number");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("queryMinecraftStatus returns offline instead of throwing", async () => {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));

  const status = await queryMinecraftStatus({
    host: "127.0.0.1",
    port: address.port,
    timeoutMs: 100,
  });
  assert.equal(status.status, "offline");
  assert.equal(status.latencyMs, null);
  assert.match(status.error ?? "", /ECONN|refused|connect/i);
});

test("computeLocalStatus uses the ping when the server isn't stealthed", async () => {
  const status = await computeLocalStatus({
    liveEnv: async () => ({ ENABLE_STATUS: "TRUE", VERSION: "26.1.2" }),
    ping: async () => REACHABLE_PING,
    rconList: throws, // RCON must not be touched on the happy ping path
  });
  assert.equal(status.status, "online");
  assert.equal(status.source, "ping");
  assert.equal(status.stealth, false);
  assert.equal(status.players.online, 1);
  assert.equal(status.motd, "Private Server");
});

test("computeLocalStatus reports sleeping without waking Java", async () => {
  const status = await computeLocalStatus({
    liveEnv: async () => ({
      ENABLE_STATUS: "TRUE",
      VERSION: "1.21.1",
      MOTD: "Sleeping world",
      MAX_PLAYERS: "12",
    }),
    isPaused: () => true,
    ping: throws,
    rconList: throws,
  });
  assert.equal(status.status, "online");
  assert.equal(status.source, "sleep");
  assert.equal(status.sleeping, true);
  assert.equal(status.players.online, 0);
  assert.equal(status.players.max, 12);
  assert.equal(status.version.name, "1.21.1");
  assert.equal(status.motd, "Sleeping world");
});

test("computeLocalStatus reports native sleep after the full empty delay", async () => {
  resetSmartSleepInference();
  const env = async () => ({
    ENABLE_STATUS: "TRUE",
    VERSION: "26.1.2",
    PAUSE_WHEN_EMPTY_SECONDS: "60",
  });
  const emptyPing: ServerListPingResult = {
    ...REACHABLE_PING,
    players: { online: 0, max: 20, sample: [] },
  };

  const first = await computeLocalStatus({
    liveEnv: env,
    ping: async () => emptyPing,
    rconList: throws,
    now: () => 1_000,
  });
  assert.equal(first.sleeping, false);

  const sleeping = await computeLocalStatus({
    liveEnv: env,
    ping: async () => emptyPing,
    rconList: throws,
    now: () => 61_000,
  });
  assert.equal(sleeping.source, "sleep");
  assert.equal(sleeping.sleeping, true);

  const awake = await computeLocalStatus({
    liveEnv: env,
    ping: async () => REACHABLE_PING,
    rconList: throws,
    now: () => 62_000,
  });
  assert.equal(awake.source, "ping");
  assert.equal(awake.sleeping, false);
});

test("computeLocalStatus falls back to RCON under stealth without pinging", async () => {
  const status = await computeLocalStatus({
    liveEnv: async () => ({ ENABLE_STATUS: "FALSE", VERSION: "26.1.2" }),
    ping: throws, // the doomed ping is skipped entirely under stealth
    rconList: async () =>
      "There are 2 of a max of 20 players online: Steve, Alex",
  });
  assert.equal(status.status, "online");
  assert.equal(status.source, "rcon");
  assert.equal(status.stealth, true);
  assert.equal(status.players.online, 2);
  assert.equal(status.players.max, 20);
  assert.deepEqual(
    status.players.sample.map((p) => p.name),
    ["Steve", "Alex"],
  );
  assert.equal(status.version.name, "26.1.2");
  assert.equal(status.motd, null);
  assert.equal(status.latencyMs, null);
});

test("computeLocalStatus reports offline when stealthed and RCON is down", async () => {
  const status = await computeLocalStatus({
    liveEnv: async () => ({ ENABLE_STATUS: "FALSE" }),
    ping: throws,
    rconList: async () => {
      throw new Error("Minecraft server unreachable: ECONNREFUSED");
    },
  });
  assert.equal(status.status, "offline");
  assert.equal(status.stealth, true);
});

test("computeLocalStatus probes RCON when a non-stealth ping fails (toggle race)", async () => {
  // Stealth was just turned on but the 30s live-env cache still reads TRUE, so
  // the ping fails; RCON confirms the server is actually up.
  const status = await computeLocalStatus({
    liveEnv: async () => ({ ENABLE_STATUS: "TRUE", VERSION: "26.1.2" }),
    ping: async () => UNREACHABLE_PING,
    rconList: async () => "There are 0 of a max of 20 players online:",
  });
  assert.equal(status.status, "online");
  assert.equal(status.source, "rcon");
  assert.equal(status.stealth, true);
  assert.equal(status.players.online, 0);
});

test("computeLocalStatus reports offline when both ping and RCON fail", async () => {
  const status = await computeLocalStatus({
    liveEnv: async () => ({}),
    ping: async () => UNREACHABLE_PING,
    rconList: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(status.status, "offline");
  assert.equal(status.source, "ping");
  assert.equal(status.stealth, false);
  assert.match(status.error ?? "", /ECONNREFUSED/);
});

test("parseListReply handles names, counts, empty rosters, and uuid suffixes", () => {
  const full = parseListReply(
    "There are 2 of a max of 20 players online: Steve, Alex",
  );
  assert.equal(full.online, 2);
  assert.equal(full.max, 20);
  assert.deepEqual(
    full.sample.map((p) => p.name),
    ["Steve", "Alex"],
  );

  const empty = parseListReply("There are 0 of a max of 20 players online:");
  assert.equal(empty.online, 0);
  assert.deepEqual(empty.sample, []);

  const withUuids = parseListReply(
    "There are 1 of a max of 20 players online: Steve (uuid-1234)",
  );
  assert.deepEqual(
    withUuids.sample.map((p) => p.name),
    ["Steve"],
  );
});

function framePacket(payload: Buffer): Buffer {
  return Buffer.concat([writeVarInt(payload.length), payload]);
}

function writeString(value: string): Buffer {
  const body = Buffer.from(value, "utf8");
  return Buffer.concat([writeVarInt(body.length), body]);
}

function writeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let current = value >>> 0;
  do {
    let temp = current & 0x7f;
    current >>>= 7;
    if (current !== 0) temp |= 0x80;
    bytes.push(temp);
  } while (current !== 0);
  return Buffer.from(bytes);
}
