import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import dns from "node:dns/promises";
import type { LookupAddress, SrvRecord } from "node:dns";
import type { AddressInfo } from "node:net";
import {
  isPrivateAddress,
  pingMinecraftServer,
  writeVarInt,
} from "./server-list-ping.js";

// --- SSRF guard: isPrivateAddress ------------------------------------------

test("isPrivateAddress flags IPv4 private and reserved ranges", () => {
  for (const ip of [
    "10.0.0.1",
    "10.255.255.255",
    "127.0.0.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.1.1",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
  ]) {
    assert.equal(isPrivateAddress(ip), true, `${ip} should be private`);
  }
});

test("isPrivateAddress allows public IPv4", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "203.0.113.9"]) {
    assert.equal(isPrivateAddress(ip), false, `${ip} should be public`);
  }
});

test("isPrivateAddress flags IPv6 loopback, ULA, and link-local", () => {
  for (const ip of ["::1", "::", "fc00::1", "fd12:3456::1", "fe80::1"]) {
    assert.equal(isPrivateAddress(ip), true, `${ip} should be private`);
  }
});

test("isPrivateAddress allows public IPv6 and classifies IPv4-mapped", () => {
  assert.equal(isPrivateAddress("2606:4700::1111"), false);
  assert.equal(isPrivateAddress("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateAddress("::ffff:8.8.8.8"), false);
});

test("isPrivateAddress treats anything unparseable as private", () => {
  assert.equal(isPrivateAddress("not-an-ip"), true);
  assert.equal(isPrivateAddress(""), true);
});

// --- pingMinecraftServer ---------------------------------------------------

test("pingMinecraftServer refuses a private address by default", async () => {
  const result = await pingMinecraftServer({ host: "127.0.0.1", port: 25565 });
  assert.equal(result.reachable, false);
  assert.match(result.error ?? "", /private/i);
});

test("pingMinecraftServer reads a status response from a server", async () => {
  const server = net.createServer((socket) => {
    socket.once("data", () => {
      const payload = JSON.stringify({
        version: { name: "Paper 1.21.4", protocol: 769 },
        players: { online: 4, max: 20, sample: [{ id: "u", name: "Dev" }] },
        description: { text: "Hello" },
      });
      socket.write(framePacket(Buffer.concat([writeVarInt(0), writeString(payload)])));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const result = await pingMinecraftServer({
      host: "127.0.0.1",
      port,
      timeoutMs: 500,
      // The mock listens on loopback: bypass the SSRF guard for the test.
      allowPrivateAddresses: true,
    });
    assert.equal(result.reachable, true);
    assert.equal(result.version.name, "Paper 1.21.4");
    assert.equal(result.players.online, 4);
    assert.equal(result.players.max, 20);
    assert.equal(result.motd, "Hello");
    assert.equal(result.error, null);
    assert.equal(typeof result.latencyMs, "number");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("pingMinecraftServer reports a refused connection as unreachable", async () => {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));

  const result = await pingMinecraftServer({
    host: "127.0.0.1",
    port,
    timeoutMs: 200,
    allowPrivateAddresses: true,
  });
  assert.equal(result.reachable, false);
  assert.equal(result.latencyMs, null);
  assert.ok(result.error);
});

// --- SRV resolution --------------------------------------------------------
//
// The pinger imports `dns from "node:dns/promises"`. ESM module namespaces
// are shared singletons, so monkey-patching `dns.resolveSrv` / `dns.lookup`
// here also patches the bindings the source reads at call time. Every SRV
// test below restores the originals to keep tests independent.

interface SrvFixtures {
  resolveSrv?: (name: string) => Promise<SrvRecord[]>;
  lookup?: (
    host: string,
    opts: { all: true },
  ) => Promise<LookupAddress[]>;
}

async function withDns<T>(
  fixtures: SrvFixtures,
  body: () => Promise<T>,
): Promise<T> {
  const originalResolveSrv = dns.resolveSrv;
  const originalLookup = dns.lookup;
  if (fixtures.resolveSrv) {
    (dns as { resolveSrv: typeof dns.resolveSrv }).resolveSrv =
      fixtures.resolveSrv;
  }
  if (fixtures.lookup) {
    (dns as { lookup: typeof dns.lookup }).lookup =
      fixtures.lookup as typeof dns.lookup;
  }
  try {
    return await body();
  } finally {
    (dns as { resolveSrv: typeof dns.resolveSrv }).resolveSrv =
      originalResolveSrv;
    (dns as { lookup: typeof dns.lookup }).lookup = originalLookup;
  }
}

/** Spin up a one-shot mock MC server that answers a single status request. */
async function withMockServer<T>(
  body: (port: number) => Promise<T>,
): Promise<T> {
  const server = net.createServer((socket) => {
    socket.once("data", () => {
      const payload = JSON.stringify({
        version: { name: "Paper 1.21.4", protocol: 769 },
        players: { online: 1, max: 20, sample: [] },
        description: { text: "ok" },
      });
      socket.write(
        framePacket(Buffer.concat([writeVarInt(0), writeString(payload)])),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await body(port);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("pingMinecraftServer follows _minecraft._tcp SRV when no port is given", async () => {
  // Real-world shape from the user's deploy: friends.beacon-mc.io publishes
  // an SRV at _minecraft._tcp.friends.beacon-mc.io pointing back to
  // friends.beacon-mc.io:25565. A plain A-only ping on the default port
  // misses what the Java client would do; SRV is the canonical path.
  await withMockServer(async (port) => {
    const calls: { srv: string[]; lookup: string[] } = { srv: [], lookup: [] };
    await withDns(
      {
        resolveSrv: async (name) => {
          calls.srv.push(name);
          return [
            {
              name: "friends.beacon-mc.io",
              port,
              priority: 0,
              weight: 5,
            },
          ];
        },
        lookup: async (host) => {
          calls.lookup.push(host);
          return [{ address: "127.0.0.1", family: 4 }];
        },
      },
      async () => {
        const result = await pingMinecraftServer({
          host: "friends.beacon-mc.io",
          allowPrivateAddresses: true,
        });
        assert.equal(result.reachable, true);
        assert.equal(result.players.max, 20);
      },
    );
    assert.deepEqual(calls.srv, ["_minecraft._tcp.friends.beacon-mc.io"]);
    // The A lookup runs against the SRV target, not the original host.
    assert.deepEqual(calls.lookup, ["friends.beacon-mc.io"]);
  });
});

test("pingMinecraftServer picks the lowest-priority SRV record", async () => {
  await withMockServer(async (port) => {
    let chosen: { host: string; port: number } | null = null;
    await withDns(
      {
        resolveSrv: async () => [
          { name: "high.example.com", port: 9999, priority: 50, weight: 1 },
          { name: "low.example.com", port, priority: 0, weight: 1 },
          { name: "mid.example.com", port: 9998, priority: 10, weight: 1 },
        ],
        lookup: async (host) => {
          chosen = { host, port: 0 };
          return [{ address: "127.0.0.1", family: 4 }];
        },
      },
      async () => {
        const result = await pingMinecraftServer({
          host: "play.example.com",
          allowPrivateAddresses: true,
        });
        assert.equal(result.reachable, true);
      },
    );
    assert.equal((chosen as { host: string } | null)?.host, "low.example.com");
  });
});

test("pingMinecraftServer falls back to host:25565 when no SRV record exists", async () => {
  // dns.resolveSrv rejects with ENODATA when the name has no SRV record.
  // The pinger treats every SRV failure as "no record" and falls through
  // to plain A on the *original* host. Verify the call shape rather than
  // the connection outcome — we don't want this test to flap based on
  // whatever happens to be listening on the dev machine's 25565 — by
  // routing the A lookup at a guaranteed-refused address (TEST-NET-1).
  const noSrv = Object.assign(new Error("queryTcp ENODATA"), {
    code: "ENODATA",
  });
  const calls: { srv: string[]; lookup: string[] } = { srv: [], lookup: [] };
  await withDns(
    {
      resolveSrv: async (name) => {
        calls.srv.push(name);
        throw noSrv;
      },
      lookup: async (host) => {
        calls.lookup.push(host);
        // 192.0.2.1 is reserved (RFC 5737, TEST-NET-1): nothing listens there.
        return [{ address: "192.0.2.1", family: 4 }];
      },
    },
    async () => {
      const result = await pingMinecraftServer({
        host: "play.example.com",
        timeoutMs: 200,
        allowPrivateAddresses: true,
      });
      assert.equal(result.reachable, false);
      // The error must come from the connection attempt, not the SRV miss:
      // SRV "no record" is a graceful path, not a surfaced failure.
      assert.doesNotMatch(result.error ?? "", /ENODATA|SRV/);
    },
  );
  assert.deepEqual(calls.srv, ["_minecraft._tcp.play.example.com"]);
  // Fallback path: A lookup runs against the original host, not an SRV target.
  assert.deepEqual(calls.lookup, ["play.example.com"]);
});

test("pingMinecraftServer skips SRV when an explicit port is supplied", async () => {
  await withMockServer(async (port) => {
    let srvCalled = false;
    await withDns(
      {
        resolveSrv: async () => {
          srvCalled = true;
          return [];
        },
        lookup: async () => [{ address: "127.0.0.1", family: 4 }],
      },
      async () => {
        const result = await pingMinecraftServer({
          host: "play.example.com",
          port,
          allowPrivateAddresses: true,
        });
        assert.equal(result.reachable, true);
      },
    );
    assert.equal(srvCalled, false);
  });
});

test("pingMinecraftServer skips SRV for an IP literal", async () => {
  await withMockServer(async (port) => {
    let srvCalled = false;
    await withDns(
      {
        resolveSrv: async () => {
          srvCalled = true;
          return [];
        },
      },
      async () => {
        const result = await pingMinecraftServer({
          host: "127.0.0.1",
          port,
          allowPrivateAddresses: true,
        });
        assert.equal(result.reachable, true);
      },
    );
    assert.equal(srvCalled, false);
  });
});

function framePacket(payload: Buffer): Buffer {
  return Buffer.concat([writeVarInt(payload.length), payload]);
}

function writeString(value: string): Buffer {
  const body = Buffer.from(value, "utf8");
  return Buffer.concat([writeVarInt(body.length), body]);
}
