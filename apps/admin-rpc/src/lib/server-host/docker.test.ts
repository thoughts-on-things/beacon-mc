import assert from "node:assert/strict";
import { test } from "node:test";

import type { ContainerRawInspect } from "../docker.js";
import {
  ensureUdpPortBinding,
  readPublishedPorts,
  recreatePayload,
} from "./docker.js";

const mib = (value: number) => value * 1024 * 1024;

function makeRawInspect(
  env: string[],
  hostConfig: Record<string, unknown> = {},
  image = "itzg/minecraft-server:java25",
): ContainerRawInspect {
  return {
    Id: "abc123",
    Name: "/minecraft",
    Image: image,
    Config: {
      Image: image,
      Env: env,
      Labels: { "com.docker.compose.project": "mc" },
      Healthcheck: {},
    },
    HostConfig: {
      RestartPolicy: { Name: "unless-stopped" },
      Binds: ["./data:/data"],
      PortBindings: { "25565/tcp": [{ HostPort: "25565" }] },
      ...hostConfig,
    },
    NetworkSettings: {
      Networks: {
        mc_default: { Aliases: ["minecraft"] },
      },
    },
  };
}

test("recreatePayload preserves HostConfig + Image but swaps Env", () => {
  const raw: ContainerRawInspect = {
    Id: "abc",
    Name: "/minecraft",
    Image: "itzg/minecraft-server:java25",
    Config: {
      Image: "itzg/minecraft-server:java25",
      Env: ["VERSION=1.21.4", "EULA=TRUE", "TYPE=PAPER"],
      Labels: { "x.label": "y" },
    },
    HostConfig: {
      Binds: ["./data:/data"],
      RestartPolicy: { Name: "unless-stopped" },
    },
    NetworkSettings: { Networks: { mc_default: { Aliases: ["minecraft"] } } },
  };
  const payload = recreatePayload(raw, ["VERSION=1.21.5", "EULA=TRUE", "TYPE=PAPER"]);
  assert.equal((payload as { Image: string }).Image, "itzg/minecraft-server:java25");
  assert.deepEqual((payload as { Env: string[] }).Env, [
    "VERSION=1.21.5",
    "EULA=TRUE",
    "TYPE=PAPER",
  ]);
  const networkingConfig = (payload as { NetworkingConfig?: { EndpointsConfig: Record<string, unknown> } })
    .NetworkingConfig;
  assert.ok(networkingConfig);
  assert.ok(networkingConfig.EndpointsConfig["mc_default"]);
  assert.deepEqual(
    (payload as { HostConfig: Record<string, unknown> }).HostConfig
      .RestartPolicy,
    { Name: "unless-stopped" },
  );
});

test("recreatePayload resizes an existing Minecraft memory cap from MEMORY overrides", () => {
  const raw: ContainerRawInspect = {
    Id: "abc",
    Name: "/minecraft",
    Image: "itzg/minecraft-server:java25",
    Config: {
      Image: "itzg/minecraft-server:java25",
      Env: ["VERSION=1.21.4", "EULA=TRUE", "TYPE=PAPER", "MEMORY=8G"],
    },
    HostConfig: {
      Memory: mib(12 * 1024),
      MemorySwap: mib(12 * 1024),
      MemoryReservation: mib(20 * 1024),
      RestartPolicy: { Name: "unless-stopped" },
    },
    NetworkSettings: { Networks: { mc_default: { Aliases: ["minecraft"] } } },
  };

  const payload = recreatePayload(raw, [
    "VERSION=1.21.4",
    "EULA=TRUE",
    "TYPE=PAPER",
    "MEMORY=8G",
    "MAX_MEMORY=12G",
  ]);

  const hostConfig = (payload as { HostConfig: Record<string, unknown> }).HostConfig;
  assert.equal(hostConfig.Memory, mib(18 * 1024));
  assert.equal(hostConfig.MemorySwap, mib(18 * 1024));
  assert.equal(hostConfig.MemoryReservation, mib(18 * 1024));
  assert.deepEqual(hostConfig.RestartPolicy, { Name: "unless-stopped" });
});

test("recreatePayload applies an opt-in MC_CPU_LIMIT to NanoCpus", () => {
  const prev = process.env.MC_CPU_LIMIT;
  process.env.MC_CPU_LIMIT = "3";
  try {
    const env = ["VERSION=1.21.4", "EULA=TRUE", "TYPE=PAPER", "MEMORY=8G"];
    const raw = makeRawInspect(env, { Memory: mib(12 * 1024) });
    const payload = recreatePayload(raw, env);
    const hostConfig = (payload as { HostConfig: Record<string, unknown> }).HostConfig;
    assert.equal(hostConfig.NanoCpus, 3_000_000_000);
    // Memory is still reconciled alongside the new CPU cap.
    assert.equal(hostConfig.Memory, mib(12 * 1024));
    assert.deepEqual(hostConfig.RestartPolicy, { Name: "unless-stopped" });
  } finally {
    if (prev === undefined) delete process.env.MC_CPU_LIMIT;
    else process.env.MC_CPU_LIMIT = prev;
  }
});

test("recreatePayload leaves NanoCpus unmanaged when MC_CPU_LIMIT is unset or 0", () => {
  const prev = process.env.MC_CPU_LIMIT;
  const env = ["VERSION=1.21.4", "EULA=TRUE", "TYPE=PAPER", "MEMORY=8G"];
  try {
    // 0 / empty: opt-out — never imposes a cap on an uncapped container.
    for (const value of ["0", ""]) {
      process.env.MC_CPU_LIMIT = value;
      const raw = makeRawInspect(env, { Memory: mib(12 * 1024) });
      const payload = recreatePayload(raw, env);
      const hostConfig = (payload as { HostConfig: Record<string, unknown> }).HostConfig;
      assert.equal(hostConfig.NanoCpus, undefined);
    }
    // Entirely unset: a cap already on the container is carried forward as-is.
    delete process.env.MC_CPU_LIMIT;
    const raw = makeRawInspect(env, { Memory: mib(12 * 1024), NanoCpus: 2_000_000_000 });
    const payload = recreatePayload(raw, env);
    const hostConfig = (payload as { HostConfig: Record<string, unknown> }).HostConfig;
    assert.equal(hostConfig.NanoCpus, 2_000_000_000);
  } finally {
    if (prev === undefined) delete process.env.MC_CPU_LIMIT;
    else process.env.MC_CPU_LIMIT = prev;
  }
});

test("ensureUdpPortBinding adds the udp port to a container that lacks it", () => {
  // A beacon created before the compose voice port existed: only the TCP game
  // port is bound.
  const payload: Record<string, unknown> = {
    ExposedPorts: { "25565/tcp": {} },
    HostConfig: {
      PortBindings: { "25565/tcp": [{ HostIp: "", HostPort: "25565" }] },
      RestartPolicy: { Name: "unless-stopped" },
    },
  };
  ensureUdpPortBinding(payload, 24454, 24454);

  assert.deepEqual(payload.ExposedPorts, {
    "25565/tcp": {},
    "24454/udp": {},
  });
  const hostConfig = payload.HostConfig as Record<string, unknown>;
  assert.deepEqual(hostConfig.PortBindings, {
    "25565/tcp": [{ HostIp: "", HostPort: "25565" }],
    "24454/udp": [{ HostIp: "", HostPort: "24454" }],
  });
  // Untouched HostConfig fields survive.
  assert.deepEqual(hostConfig.RestartPolicy, { Name: "unless-stopped" });
});

test("ensureUdpPortBinding preserves an existing voice binding", () => {
  // A fresh container Compose already mapped the port (custom host port).
  const payload: Record<string, unknown> = {
    ExposedPorts: { "24454/udp": {} },
    HostConfig: {
      PortBindings: { "24454/udp": [{ HostIp: "", HostPort: "24460" }] },
    },
  };
  ensureUdpPortBinding(payload, 24454, 24454);
  const hostConfig = payload.HostConfig as Record<string, unknown>;
  // Not overwritten with the default host port.
  assert.deepEqual(hostConfig.PortBindings, {
    "24454/udp": [{ HostIp: "", HostPort: "24460" }],
  });
});

test("ensureUdpPortBinding binds voice and Bedrock side by side", () => {
  const payload: Record<string, unknown> = {};
  ensureUdpPortBinding(payload, 24454, 24454);
  ensureUdpPortBinding(payload, 19132, 19140);
  assert.deepEqual(payload.ExposedPorts, { "24454/udp": {}, "19132/udp": {} });
  assert.deepEqual((payload.HostConfig as Record<string, unknown>).PortBindings, {
    "24454/udp": [{ HostIp: "", HostPort: "24454" }],
    "19132/udp": [{ HostIp: "", HostPort: "19140" }],
  });
});

test("ensureUdpPortBinding handles a payload with no port maps yet", () => {
  const payload: Record<string, unknown> = {};
  ensureUdpPortBinding(payload, 24454, 24454);
  assert.deepEqual(payload.ExposedPorts, { "24454/udp": {} });
  assert.deepEqual((payload.HostConfig as Record<string, unknown>).PortBindings, {
    "24454/udp": [{ HostIp: "", HostPort: "24454" }],
  });
});


test("readPublishedPorts reads the first host binding of each port", () => {
  assert.deepEqual(
    readPublishedPorts({
      PortBindings: {
        "25565/tcp": [{ HostIp: "", HostPort: "25570" }],
        "24454/udp": [{ HostPort: "24460" }, { HostPort: "1" }],
        "19132/udp": [],
        "8080": [{ HostPort: "not-a-port" }],
      },
    }),
    [
      { protocol: "tcp", serverPort: 25565, hostPort: 25570 },
      { protocol: "udp", serverPort: 24454, hostPort: 24460 },
    ],
  );
  assert.deepEqual(readPublishedPorts(undefined), []);
});
