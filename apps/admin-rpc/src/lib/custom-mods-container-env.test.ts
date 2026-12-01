import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { CustomModSource } from "@beacon/shared/custom-mods";
import {
  saveCustomModSource,
  upsertCustomModCredential,
} from "@beacon/shared/custom-mods-service";

import { createDb, type DB } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";
import { buildZip } from "../test-support/zip.js";
import type { FetchLike } from "./custom-mod-fetch.js";
import { resolveCustomModsContainerEnv } from "./custom-mods-container-env.js";

const JAR = buildZip({ "fabric.mod.json": JSON.stringify({ id: "x" }) });
const SHA256 = createHash("sha256").update(JAR).digest("hex");
const SHA1 = createHash("sha1").update(JAR).digest("hex");
const SHA512 = createHash("sha512").update(JAR).digest("hex");
const VERSION_ID = SHA256.slice(0, 16);

function withEnv(): { db: DB; cacheDir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "custom-mods-env-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  return {
    db,
    cacheDir: join(dir, "cache"),
    cleanup: () => {
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

function source(over: Partial<CustomModSource> = {}): CustomModSource {
  return {
    id: "my-mod-abc123",
    name: "My Mod",
    spec: { kind: "github-release", repo: "me/my-mod", assetPattern: "*.jar", includePrereleases: false },
    credentialId: null,
    versions: [
      {
        versionId: VERSION_ID,
        label: "v1.0.0",
        filename: "my-mod-1.0.0.jar",
        sizeBytes: JAR.length,
        sha1: SHA1,
        sha256: SHA256,
        sha512: SHA512,
        downloadUrl: "https://api.github.com/repos/me/my-mod/releases/assets/7",
        prerelease: false,
        publishedAt: "2026-11-01T00:00:00Z",
        fetchedAt: "2026-11-01T00:00:00Z",
        changelog: null,
        metadata: {
          modId: "x",
          name: null,
          version: null,
          description: null,
          loaders: ["fabric"],
          projectType: "mod",
          minecraftRequirement: null,
        },
      },
    ],
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    ...over,
  };
}

const noLog = () => {};
const BASE_ENV = ["TYPE=FABRIC", "VERSION=26.3"];

test("leaves the env alone when no custom mods are staged", async () => {
  const { db, cacheDir, cleanup } = withEnv();
  try {
    const env = [...BASE_ENV, "MODS=https://edge.forgecdn.net/a.jar"];
    assert.deepEqual(await resolveCustomModsContainerEnv(env, db, noLog, { cacheDir }), env);
  } finally {
    cleanup();
  }
});

test("appends the cached jar's container path after CurseForge's URLs", async () => {
  const { db, cacheDir, cleanup } = withEnv();
  try {
    saveCustomModSource(db, source());
    mkdirSync(join(cacheDir, SHA256), { recursive: true });
    writeFileSync(join(cacheDir, SHA256, "my-mod-1.0.0.jar"), JAR);
    const fetchImpl: FetchLike = async () => {
      throw new Error("must not hit the network when cached");
    };
    const out = await resolveCustomModsContainerEnv(
      [
        ...BASE_ENV,
        "MODS=https://edge.forgecdn.net/a.jar",
        `BEACON_CUSTOM_MODS=my-mod-abc123:${VERSION_ID}`,
      ],
      db,
      noLog,
      { cacheDir, fetchImpl },
    );
    assert.ok(
      out.includes(
        `MODS=https://edge.forgecdn.net/a.jar,/data/.beacon/custom-mods/${SHA256}/my-mod-1.0.0.jar`,
      ),
    );
  } finally {
    cleanup();
  }
});

test("re-downloads a missing jar with its credential and verifies the hash", async () => {
  const { db, cacheDir, cleanup } = withEnv();
  try {
    const credential = upsertCustomModCredential(db, {
      label: "gh",
      host: "api.github.com",
      token: "ghp_x",
    });
    saveCustomModSource(db, source({ credentialId: credential.id }));
    const auth: (string | undefined)[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      auth.push((init.headers as Record<string, string>).authorization);
      if (url.startsWith("https://api.github.com/")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://objects.githubusercontent.com/blob?sig=1" },
        });
      }
      return new Response(JAR);
    };
    const out = await resolveCustomModsContainerEnv(
      [...BASE_ENV, `BEACON_CUSTOM_MODS=my-mod-abc123:${VERSION_ID}`],
      db,
      noLog,
      { cacheDir, fetchImpl },
    );
    assert.deepEqual(auth, ["Bearer ghp_x", undefined]);
    assert.ok(out.includes(`MODS=/data/.beacon/custom-mods/${SHA256}/my-mod-1.0.0.jar`));
  } finally {
    cleanup();
  }
});

test("refuses to boot bytes that don't match the pin", async () => {
  const { db, cacheDir, cleanup } = withEnv();
  try {
    saveCustomModSource(db, source());
    const fetchImpl: FetchLike = async () =>
      new Response(buildZip({ "plugin.yml": "name: Other\n" }));
    await assert.rejects(
      resolveCustomModsContainerEnv(
        [...BASE_ENV, `BEACON_CUSTOM_MODS=my-mod-abc123:${VERSION_ID}`],
        db,
        noLog,
        { cacheDir, fetchImpl },
      ),
      /different bytes.*container left running/,
    );
  } finally {
    cleanup();
  }
});

test("uses PLUGINS on a Bukkit-family server and fails on unknown versions", async () => {
  const { db, cacheDir, cleanup } = withEnv();
  try {
    saveCustomModSource(db, source());
    mkdirSync(join(cacheDir, SHA256), { recursive: true });
    writeFileSync(join(cacheDir, SHA256, "my-mod-1.0.0.jar"), JAR);
    const out = await resolveCustomModsContainerEnv(
      ["TYPE=PAPER", "VERSION=26.3", `BEACON_CUSTOM_MODS=my-mod-abc123:${VERSION_ID}`],
      db,
      noLog,
      { cacheDir },
    );
    assert.ok(out.some((e) => e.startsWith("PLUGINS=/data/.beacon/custom-mods/")));
    await assert.rejects(
      resolveCustomModsContainerEnv(
        [...BASE_ENV, "BEACON_CUSTOM_MODS=my-mod-abc123:ffffffffffffffff"],
        db,
        noLog,
        { cacheDir },
      ),
      /no longer in the library/,
    );
  } finally {
    cleanup();
  }
});
