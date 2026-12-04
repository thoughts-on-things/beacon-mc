import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { settings } from "@beacon/shared/db";
import type { MinecraftServerStatus } from "@beacon/shared/server-status";
import { parseHeartbeat } from "@thoughts-on-things/beacon-protocol";
import { DEFAULT_ATLAS_LISTING } from "@thoughts-on-things/beacon-protocol/publish";
import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import { BEACON_PUBLISH_JOB, runPublishTick } from "./beacon-publisher.js";
import { scheduledJobs } from "@beacon/shared/db";
import { eq } from "drizzle-orm";

const ONLINE_STATUS: MinecraftServerStatus = {
  status: "online",
  source: "ping",
  sleeping: false,
  stealth: false,
  checkedAt: new Date().toISOString(),
  latencyMs: 12,
  version: { name: "1.21.4", protocol: 767 },
  motd: "Test",
  players: { online: 5, max: 20, sample: [] },
  error: null,
  diagnostics: { host: "minecraft", port: 25565, timeoutMs: 2500 },
};

// The beacon's single Atlas credential now lives in env, not the settings row.
// These are the values the publisher reads for identity, the bearer secret, and
// the POST base URL. `BEACON_ID` is a valid opaque beaconId (matches the
// heartbeat schema's url-safe id regex) so projection succeeds.
const TEST_BEACON_ID = "atlas_testBeacon01";
const TEST_SECRET = "s".repeat(43);
const TEST_ATLAS_URL = "https://atlas.example.com";

const ATLAS_ENV_KEYS = [
  "BEACON_AUTH_CLIENT_ID",
  "BEACON_AUTH_CLIENT_SECRET",
  "BEACON_ATLAS_URL",
  "BEACON_ATLAS_INTERNAL_URL",
] as const;

/**
 * Run `fn` with the given Atlas env overrides applied, restoring the prior env
 * afterward. Keys mapped to `undefined` are deleted (e.g. to clear the internal
 * URL so the public URL wins, or to simulate a missing credential).
 */
async function withAtlasEnv(
  overrides: Partial<Record<(typeof ATLAS_ENV_KEYS)[number], string | undefined>>,
  fn: () => Promise<void>,
): Promise<void> {
  const prior = new Map<string, string | undefined>();
  for (const key of ATLAS_ENV_KEYS) prior.set(key, process.env[key]);
  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fn();
  } finally {
    for (const [key, value] of prior) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** Env overrides that make the beacon's Atlas credentials complete. */
function completeAtlasEnv() {
  return {
    BEACON_AUTH_CLIENT_ID: TEST_BEACON_ID,
    BEACON_AUTH_CLIENT_SECRET: TEST_SECRET,
    BEACON_ATLAS_URL: TEST_ATLAS_URL,
    // Cleared so the public URL is the unambiguous base in tests.
    BEACON_ATLAS_INTERNAL_URL: undefined,
  };
}

/** A complete, enabled atlas_listing settings value (the operator opt-in). */
function enabledListing(over: Record<string, unknown> = {}) {
  return {
    ...DEFAULT_ATLAS_LISTING,
    enabled: true,
    slug: "longshore",
    ...over,
  };
}

function writeSettings(db: DB, key: string, value: unknown): void {
  db.insert(settings)
    .values({ key, valueJson: JSON.stringify(value) })
    .onConflictDoUpdate({
      target: settings.key,
      set: { valueJson: JSON.stringify(value) },
    })
    .run();
}

async function withDb(fn: (db: DB) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mc-beacon-publisher-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  try {
    await fn(db);
  } finally {
    // Close the SQLite handle before removing the dir: on Windows an open
    // file can't be unlinked, so a lingering connection makes rmSync throw
    // EPERM. retryDelay/maxRetries ride out any residual transient lock.
    db.$client.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

/** A fetch double that records the single call it receives. */
function recordingFetch(response: Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

test("a disabled listing skips without sending", async () => {
  await withAtlasEnv(completeAtlasEnv(), async () => {
    await withDb(async (db) => {
      writeSettings(db, "atlas_listing", { ...DEFAULT_ATLAS_LISTING });
      const { impl, calls } = recordingFetch(
        new Response("{}", { status: 200 }),
      );

      const result = await runPublishTick(db, {
        fetchImpl: impl,
        queryStatus: async () => ONLINE_STATUS,
      });

      assert.equal(result.status, "skipped");
      if (result.status === "skipped") {
        assert.match(result.reason, /disabled/);
      }
      assert.equal(calls.length, 0);
    });
  });
});

test("an enabled listing with missing env credentials skips", async () => {
  // Enabled by the operator, but the Atlas registration secret is absent from
  // env — the publisher must skip (no-op), not error or POST.
  await withAtlasEnv(
    { ...completeAtlasEnv(), BEACON_AUTH_CLIENT_SECRET: undefined },
    async () => {
      await withDb(async (db) => {
        writeSettings(db, "atlas_listing", enabledListing());
        const { impl, calls } = recordingFetch(
          new Response("{}", { status: 200 }),
        );

        const result = await runPublishTick(db, {
          fetchImpl: impl,
          queryStatus: async () => ONLINE_STATUS,
        });

        assert.equal(result.status, "skipped");
        if (result.status === "skipped") {
          assert.match(result.reason, /credentials/);
        }
        assert.equal(calls.length, 0);
      });
    },
  );
});

test("an enabled listing with env credentials projects and POSTs a valid heartbeat", async () => {
  await withAtlasEnv(completeAtlasEnv(), async () => {
    await withDb(async (db) => {
      writeSettings(db, "atlas_listing", enabledListing());
      const { impl, calls } = recordingFetch(
        Response.json({ ok: true }, { status: 200 }),
      );

      const result = await runPublishTick(db, {
        fetchImpl: impl,
        queryStatus: async () => ONLINE_STATUS,
      });

      assert.equal(result.status, "sent");
      if (result.status === "sent") {
        assert.equal(result.httpStatus, 200);
        assert.equal(result.ok, true);
      }

      // The POST targets the Atlas heartbeat endpoint with the bearer secret
      // sourced from env.
      assert.equal(calls.length, 1);
      const call = calls[0]!;
      assert.equal(call.url, `${TEST_ATLAS_URL}/api/heartbeat`);
      assert.equal(
        (call.init.headers as Record<string, string>).authorization,
        `Bearer ${TEST_SECRET}`,
      );

      // The body is a heartbeat the Atlas's own parser accepts.
      const parsed = parseHeartbeat(JSON.parse(call.init.body as string));
      assert.equal(parsed.ok, true);
      if (parsed.ok) {
        // Identity comes from the env client id; manifest carries
        // server-derived facts only.
        assert.equal(parsed.heartbeat.beaconId, TEST_BEACON_ID);
        assert.equal(parsed.heartbeat.manifest.mcVersion, "1.21.4");
        assert.equal(parsed.heartbeat.status.playersOnline, 5);
        assert.equal(parsed.heartbeat.profile, undefined);
      }

      // The run is recorded in scheduled_jobs.
      const job = db
        .select()
        .from(scheduledJobs)
        .where(eq(scheduledJobs.id, BEACON_PUBLISH_JOB))
        .all()[0];
      assert.ok(job?.lastStatus?.startsWith("sent"));
    });
  });
});

test("world size and age are read from admin-rpc's own data dir", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "mc-beacon-publisher-world-"));
  try {
    mkdirSync(join(dataDir, "world", "region"), { recursive: true });
    writeFileSync(join(dataDir, "world", "level.dat"), "x");
    writeFileSync(join(dataDir, "world", "region", "r.0.0.mca"), Buffer.alloc(3 * 1024 * 1024));

    await withAtlasEnv(completeAtlasEnv(), async () => {
      await withDb(async (db) => {
        writeSettings(db, "atlas_listing", enabledListing());
        const { impl, calls } = recordingFetch(
          Response.json({ ok: true }, { status: 200 }),
        );
        await runPublishTick(db, {
          fetchImpl: impl,
          queryStatus: async () => ONLINE_STATUS,
          dataDir,
        });

        const parsed = parseHeartbeat(JSON.parse(calls[0]!.init.body as string));
        assert.equal(parsed.ok, true);
        if (parsed.ok) {
          assert.equal(parsed.heartbeat.manifest.worldSizeMib, 3);
          assert.equal(parsed.heartbeat.manifest.worldAgeDays, 0);
        }
      });
    });
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("the internal URL overrides the public URL as the POST base", async () => {
  await withAtlasEnv(
    {
      ...completeAtlasEnv(),
      BEACON_ATLAS_INTERNAL_URL: "http://atlas:3100/",
    },
    async () => {
      await withDb(async (db) => {
        writeSettings(db, "atlas_listing", enabledListing());
        const { impl, calls } = recordingFetch(
          Response.json({ ok: true }, { status: 200 }),
        );

        const result = await runPublishTick(db, {
          fetchImpl: impl,
          queryStatus: async () => ONLINE_STATUS,
        });

        assert.equal(result.status, "sent");
        assert.equal(calls.length, 1);
        // Trailing slash stripped; internal URL wins over the public one.
        assert.equal(calls[0]!.url, "http://atlas:3100/api/heartbeat");
      });
    },
  );
});

test("a network failure is recorded as failed, not thrown", async () => {
  await withAtlasEnv(completeAtlasEnv(), async () => {
    await withDb(async (db) => {
      writeSettings(db, "atlas_listing", enabledListing());
      const failingFetch = (async () => {
        throw new Error("connection refused");
      }) as unknown as typeof fetch;

      const result = await runPublishTick(db, {
        fetchImpl: failingFetch,
        queryStatus: async () => ONLINE_STATUS,
      });

      assert.equal(result.status, "failed");
      if (result.status === "failed") {
        assert.match(result.error, /connection refused/);
      }
    });
  });
});
