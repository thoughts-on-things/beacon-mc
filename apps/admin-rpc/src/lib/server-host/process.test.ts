import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readContainerResources } from "./cgroup-stats.js";
import { LogBuffer } from "./log-buffer.js";
import { isServerEnvKey, ProcessServerHost, type ProcessServerHostOptions } from "./process.js";

// A stand-in server: prints its env on start, echoes stdin, exits 0 on
// SIGTERM, and exits 3 on the `crash` command.
const FAKE_SERVER = `
process.stdout.write("boot MOTD=" + (process.env.MOTD ?? "") + " SECRET=" + (process.env.BEACON_SESSION_SECRET ?? "") + "\\n");
process.stdin.setEncoding("utf8").on("data", (d) => {
  for (const line of d.split("\\n").filter(Boolean)) {
    if (line === "crash") process.exit(3);
    process.stdout.write("got " + line + "\\n");
  }
});
process.on("SIGTERM", () => process.exit(0));
setInterval(() => {}, 1000);
`;

const IMAGE = "itzg/minecraft-server:java25";

function withHost(
  fn: (
    make: (extra?: Partial<ProcessServerHostOptions>) => ProcessServerHost,
    stateFile: string,
  ) => Promise<void>,
) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "process-host-"));
    const stateFile = join(dir, "server-host.json");
    const hosts: ProcessServerHost[] = [];
    const make = (extra: Partial<ProcessServerHostOptions> = {}) => {
      const host = new ProcessServerHost({
        name: "minecraft",
        command: [process.execPath, "-e", FAKE_SERVER],
        cwd: dir,
        image: IMAGE,
        healthCommand: null,
        stateFile,
        baseEnv: { PATH: process.env.PATH, MOTD: "base", BEACON_SESSION_SECRET: "s3cret" },
        restartDelayMs: 20,
        stopGraceSec: 5,
        echo: null,
        ...extra,
      });
      hosts.push(host);
      return host;
    };
    try {
      await fn(make, stateFile);
    } finally {
      for (const host of hosts) await host.release();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

async function until(check: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

test(
  "process host runs the server, captures its output and types into stdin",
  withHost(async (make) => {
    const host = make();
    await host.resume();
    await until(async () => (await host.logs()).includes("boot"));
    const state = await host.inspect();
    assert.equal(state.running, true);
    assert.equal(state.health, "none");
    assert.equal(state.managed, false);

    await host.writeStdin("say hi");
    await until(async () => (await host.logs()).includes("got say hi"));
    // Beacon's own secrets never reach the server process.
    assert.match(await host.logs(), /boot MOTD=base SECRET=\n/);
    const stamped = await host.logs({ lines: 1, timestamps: true });
    assert.match(stamped, /^\d{4}-\d\d-\d\dT[\d:.]+Z got say hi\n$/);
  }),
);

test(
  "an operator stop survives a restart of admin-rpc",
  withHost(async (make) => {
    const host = make();
    await host.resume();
    await until(async () => (await host.logs()).includes("boot"));
    await host.stop({ graceSec: 5 });
    const stopped = await host.waitForStopped({ timeoutMs: 1_000 });
    assert.equal(stopped.running, false);
    assert.equal(stopped.exitCode, 0);

    const next = make();
    await next.resume();
    assert.equal((await next.inspect()).running, false);
    await next.start();
    assert.equal((await next.inspect()).running, true);
  }),
);

test(
  "a server that crashes comes back on its own",
  withHost(async (make) => {
    const host = make();
    await host.resume();
    const first = (await host.inspect()).id;
    await host.writeStdin("crash");
    await until(async () => {
      const state = await host.inspect();
      return state.running && state.id !== first;
    });
    assert.match(await host.logs(), /server exited \(code 3\)/);
  }),
);

test(
  "a replacement persists the env as changes on top of the base env",
  withHost(async (make, stateFile) => {
    const host = make();
    await host.resume();
    const def = await host.definition();
    assert.ok(def.env.includes("MOTD=base"));
    assert.ok(!def.env.some((e) => e.startsWith("BEACON_SESSION_SECRET=")));

    await host.stop({ graceSec: 5 });
    const replacement = await host.beginReplace(def, { log: () => {} });
    await replacement.create({
      image: IMAGE,
      env: ["PATH=" + process.env.PATH, "MOTD=applied", "TYPE=PAPER", "BEACON_JAVA_VERSION=25"],
      fromRuntime: "itzg",
      toRuntime: "itzg",
    });
    await host.start();
    await until(async () => (await host.logs()).includes("boot MOTD=applied"));
    await replacement.commit();

    const persisted = JSON.parse(readFileSync(stateFile, "utf8"));
    assert.deepEqual(persisted.set, { MOTD: "applied", TYPE: "PAPER" });
    assert.deepEqual(persisted.unset, []);
    assert.equal(persisted.managed, true);
    assert.equal(persisted.stopped, false);
    assert.equal((await host.inspect()).managed, true);
  }),
);

test(
  "a failed replacement rolls back to the previous env and starts it",
  withHost(async (make) => {
    const host = make();
    await host.resume();
    const def = await host.definition();
    await host.stop({ graceSec: 5 });
    const replacement = await host.beginReplace(def, { log: () => {} });
    await replacement.create({
      image: IMAGE,
      env: ["MOTD=broken"],
      fromRuntime: "itzg",
      toRuntime: "itzg",
    });
    await replacement.rollback("healthcheck failed");
    await until(async () => (await host.logs({ lines: 2 })).includes("boot MOTD=base"));
    const state = await host.inspect();
    assert.equal(state.running, true);
    assert.equal(state.managed, false);
  }),
);

test(
  "the process host refuses images and runtimes it doesn't ship",
  withHost(async (make) => {
    const host = make();
    assert.equal(host.unsupportedBoot({ image: IMAGE, runtime: "itzg" }), null);
    assert.match(
      host.unsupportedBoot({ image: "itzg/minecraft-server:java21", runtime: "itzg" }) ?? "",
      /ships itzg\/minecraft-server:java25/,
    );
    assert.match(
      host.unsupportedBoot({ image: IMAGE, runtime: "pumpkin" }) ?? "",
      /pumpkin runtime/,
    );
    assert.equal(await host.imageAvailable("itzg/minecraft-server:java21"), false);
    await assert.rejects(host.pullImage("x"), /built into this image/);
  }),
);

test(
  "health follows the probe, starting within the start period",
  withHost(async (make) => {
    let ok = false;
    const host = make({ probe: async () => ok, startPeriodMs: 60_000 });
    await host.resume();
    assert.equal((await host.inspect()).health, "starting");
    ok = true;
    const healthy = await host.waitForHealthy({ timeoutMs: 10_000, pollIntervalMs: 50 });
    assert.equal(healthy.health, "healthy");
  }),
);

test("isServerEnvKey keeps Beacon's secrets out and the server's own in", () => {
  for (const key of [
    "ADMIN_RPC_TOKEN",
    "BEACON_SESSION_SECRET",
    "CF_API_KEY",
    "GH_TOKEN",
    "NODE_ENV",
    "DATABASE_URL",
    "AWS_ACCESS_KEY_ID",
    "DB_PATH",
    "PORT",
  ]) {
    assert.equal(isServerEnvKey(key), false, key);
  }
  for (const key of ["RCON_PASSWORD", "MOTD", "PATH", "TYPE", "MEMORY"]) {
    assert.equal(isServerEnvKey(key), true, key);
  }
});

test("LogBuffer serves tail, since and timestamps like docker logs", () => {
  const buffer = new LogBuffer(3);
  buffer.write("a\nb", 1_000);
  buffer.write("\nc\n", 2_000);
  buffer.note("d", 3_000);
  assert.equal(buffer.read(), "b\nc\nd\n");
  assert.equal(buffer.read({ lines: 1 }), "d\n");
  assert.equal(buffer.read({ sinceUnixSec: 2 }), "b\nc\nd\n");
  assert.equal(buffer.read({ sinceUnixSec: 3 }), "d\n");
  assert.equal(buffer.read({ lines: 1, timestamps: true }), "1970-01-01T00:00:03.000Z d\n");
});

test("readContainerResources reads cgroup v2 and /proc like docker stats", async () => {
  const files: Record<string, string> = {
    "/sys/fs/cgroup/memory.current": "1000\n",
    "/sys/fs/cgroup/memory.stat": "anon 600\ninactive_file 300\n",
    "/sys/fs/cgroup/memory.max": "max\n",
    "/sys/fs/cgroup/cpu.stat": "usage_usec 2500\nuser_usec 2000\n",
    "/proc/stat": "cpu  10 0 5 85 0 0 0 0 0 0\ncpu0 10 0 5 85 0 0 0 0 0 0\n",
    "/proc/net/dev":
      "Inter-|   Receive\n face |bytes\n    lo: 50 1 0 0 0 0 0 0 50 1 0 0 0 0 0 0\n  eth0: 700 5 0 0 0 0 0 0 300 4 0 0 0 0 0 0\n",
  };
  const resources = await readContainerResources(async (path) => {
    const text = files[path];
    if (text === undefined) throw new Error("ENOENT");
    return text;
  });
  assert.equal(resources.memoryUsageBytes, 700);
  assert.equal(resources.memoryLimitBytes, null);
  assert.equal(resources.cpuTotalUsage, 2_500_000);
  assert.equal(resources.systemCpuUsage, 100 * 10_000_000);
  assert.equal(resources.networkRxBytes, 700);
  assert.equal(resources.networkTxBytes, 300);
});

test(
  "unreadable state never defaults to a fresh boot",
  withHost(async (make, file) => {
    const host = make();
    for (const contents of ["{", "{}", '{"stopped":"false"}']) {
      writeFileSync(file, contents);
      await assert.rejects(host.resume());
    }
    assert.equal(await host.logs(), "");
  }),
);

test(
  "concurrent starts spawn once and shutdown prevents new children",
  withHost(async (make) => {
    const host = make();
    await Promise.all([host.start(), host.start(), host.resume()]);
    assert.equal((await host.logs()).match(/started the Minecraft server/g)?.length, 1);
    await Promise.all([host.release(), host.resume()]);
    assert.equal((await host.inspect()).running, false);
    await assert.rejects(host.start(), /shutting down/);
  }),
);

test(
  "first boot enforces identity settings and drops unrelated platform values",
  withHost(async (make) => {
    const host = make({
      baseEnv: { ONLINE_MODE: "FALSE", DATABASE_URL: "private", RCON_PASSWORD: "game" },
    });
    const { env } = await host.definition();
    assert.ok(env.includes("ONLINE_MODE=TRUE"));
    assert.ok(env.includes("RCON_PASSWORD=game"));
    assert.ok(!env.some((v) => v.includes("private")));
  }),
);

test("bounded logs evict old output and limit unterminated lines", () => {
  const buffer = new LogBuffer(2);
  for (let i = 0; i < 1_000; i++) buffer.note(String(i));
  assert.equal(buffer.read(), "998\n999\n");
  buffer.write("x".repeat(100_000));
  buffer.flush();
  assert.equal(buffer.read({ lines: 0 }), "");
  assert.equal(buffer.read({ lines: 1 }).length, 16_385);
});
