import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

import { auditLog, user, userProfile } from "@beacon/shared/db";
import { buildRpcRouter, formatZodError } from "./router.js";
import { createDb, type DB } from "./db/client.js";
import { runMigrations } from "./db/migrate.js";
import { defineVerb, VerbRegistry } from "./verbs/registry.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "router-db-"));
  runMigrations(join(dir, "db.sqlite"));
  const db = createDb(join(dir, "db.sqlite"));
  return {
    db,
    cleanup: () => {
      // Close the SQLite handle before removing the dir: on Windows an open
      // file can't be unlinked, so a lingering connection makes rmSync throw
      // EPERM. retryDelay/maxRetries ride out any residual transient lock.
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

function seedAdmin(db: DB): void {
  db.insert(user).values({ id: "admin", name: "Admin" }).run();
  db.insert(userProfile)
    .values({ userId: "admin", role: "admin", status: "approved" })
    .run();
}

test("formatZodError renders a field issue as '<path>: <message>'", () => {
  const schema = z.object({ loaderVersion: z.string().min(1) });
  const result = schema.safeParse({ loaderVersion: "" });
  assert.equal(result.success, false);
  const message = formatZodError(result.error!);
  // Readable, not raw JSON: names the field and the human message.
  assert.match(message, /^loaderVersion: /);
  assert.doesNotMatch(message, /[{[]/);
});

test("formatZodError joins multiple issues with '; '", () => {
  const schema = z.object({
    name: z.string().min(1),
    mcVersion: z.string().min(1),
  });
  const result = schema.safeParse({ name: "", mcVersion: "" });
  assert.equal(result.success, false);
  const message = formatZodError(result.error!);
  assert.ok(message.includes("name: "));
  assert.ok(message.includes("mcVersion: "));
  assert.ok(message.includes("; "));
});

test("formatZodError drops the prefix for a root-level issue", () => {
  const schema = z.string();
  const result = schema.safeParse(42);
  assert.equal(result.success, false);
  const message = formatZodError(result.error!);
  // No path → no "ROOT:" noise, just the message.
  assert.doesNotMatch(message, /^: /);
  assert.ok(message.length > 0);
});

test("router rejects oversized RPC bodies before envelope parsing", async () => {
  const registry = new VerbRegistry();
  registry.register(
    defineVerb("system.ping", async () => ({ pong: true as const, ts: 0 })),
  );
  const app = buildRpcRouter({ db: {} as DB, registry });

  const res = await app.request("/rpc/system.ping", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "x".repeat(129 * 1024),
  });

  assert.equal(res.status, 413);
  const body = (await res.json()) as {
    ok: boolean;
    error: { code: string; message: string };
  };
  assert.equal(body.ok, false);
  assert.equal(body.error.code, "BAD_REQUEST");
  assert.equal(body.error.message, "request body too large");
});

test("router redacts secret fields before writing RPC audit args", async () => {
  const { db, cleanup } = withDb();
  try {
    seedAdmin(db);
    const registry = new VerbRegistry();
    registry.register(
      defineVerb("snapshot.engine.repairAccess", async () => ({
        engine: "restic" as const,
        encrypted: true,
        hasPassword: true,
        initialized: true,
        revealedPassword: null,
      })),
    );
    const app = buildRpcRouter({ db, registry });

    const res = await app.request("/rpc/snapshot.engine.repairAccess", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        caller: { userId: "admin", requestId: "req-1" },
        args: { encrypted: true, password: "restic-secret" },
      }),
    });

    assert.equal(res.status, 200);
    const audit = db.select().from(auditLog).all()[0]!;
    assert.equal(audit.verb, "snapshot.engine.repairAccess");
    assert.equal(audit.argsJson, JSON.stringify({ encrypted: true, password: "[redacted]" }));
    assert.ok(!audit.argsJson!.includes("restic-secret"));
  } finally {
    cleanup();
  }
});
