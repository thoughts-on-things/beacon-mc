import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "@beacon/shared/db";

import { createApiTokenService, MAX_API_TOKENS } from "./api-token-core.js";

// The real api_token migration, so the test can't drift from the table.
const MIGRATION = readFileSync(
  new URL("../../../admin-rpc/src/db/migrations/0014_api_tokens.sql", import.meta.url),
  "utf8",
).replaceAll("--> statement-breakpoint", "");

function fixture() {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE user (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL);
    CREATE TABLE user_profile (user_id TEXT PRIMARY KEY NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL);
    CREATE TABLE audit_log (id TEXT PRIMARY KEY NOT NULL);
    ${MIGRATION}
  `);
  const addUser = (id: string, role: string, status = "approved") => {
    sqlite.prepare("INSERT INTO user VALUES (?, ?)").run(id, id.toUpperCase());
    sqlite.prepare("INSERT INTO user_profile VALUES (?, ?, ?)").run(id, role, status);
  };
  addUser("admin", "admin");
  const service = createApiTokenService(drizzle(sqlite, { schema }));
  return { sqlite, service, addUser };
}

describe("API tokens", () => {
  it("mints a bcn_ token, stores only its hash, and resolves it to the admin", () => {
    const { sqlite, service } = fixture();
    const { id, token } = service.mint("admin", { label: " CI ", expiresInDays: null });
    assert.match(token, /^bcn_.{20,}$/);

    const stored = sqlite.prepare("SELECT token_hash, label FROM api_token WHERE id = ?").get(id) as {
      token_hash: string;
      label: string;
    };
    assert.notEqual(stored.token_hash, token);
    assert.ok(!stored.token_hash.includes(token.slice(4)));
    assert.equal(stored.label, "CI");

    assert.deepEqual(service.resolve(token), { userId: "admin", tokenId: id, scope: "admin" });
    assert.deepEqual(
      service.list().map((row) => [row.label, row.ownerName]),
      [["CI", "ADMIN"]],
    );
  });

  it("keeps a read-only scope", () => {
    const { service } = fixture();
    const { token } = service.mint("admin", { label: "plan", expiresInDays: null, scope: "read" });
    assert.equal(service.resolve(token)?.scope, "read");
    assert.equal(service.list()[0]?.scope, "read");
  });

  it("rejects unknown, unprefixed, expired and revoked tokens", () => {
    const { service } = fixture();
    const now = new Date();
    const { id, token } = service.mint("admin", { label: "short", expiresInDays: 1 });
    assert.equal(service.resolve(null), null);
    assert.equal(service.resolve("bcn_nope"), null);
    assert.equal(service.resolve(token.slice(4)), null);
    assert.equal(service.resolve(token, new Date(now.getTime() + 2 * 86_400_000)), null);
    assert.ok(service.resolve(token));
    assert.equal(service.revoke(id), true);
    assert.equal(service.resolve(token), null);
    assert.equal(service.revoke(id), false);
  });

  it("stops working when its owner is no longer an approved admin", () => {
    const { sqlite, service, addUser } = fixture();
    addUser("mod", "moderator");
    const { token: modToken } = service.mint("mod", { label: "mod", expiresInDays: null });
    assert.equal(service.resolve(modToken), null);

    const { token } = service.mint("admin", { label: "ci", expiresInDays: null });
    sqlite.prepare("UPDATE user_profile SET status = 'suspended' WHERE user_id = 'admin'").run();
    assert.equal(service.resolve(token), null);
  });

  it("throttles last-used writes", () => {
    const { sqlite, service } = fixture();
    const { id, token } = service.mint("admin", { label: "ci", expiresInDays: null });
    const lastUsed = () =>
      (sqlite.prepare("SELECT last_used_at FROM api_token WHERE id = ?").get(id) as { last_used_at: number })
        .last_used_at;
    const t0 = new Date("2026-12-10T00:00:00Z");
    service.resolve(token, t0);
    const first = lastUsed();
    service.resolve(token, new Date(t0.getTime() + 60_000));
    assert.equal(lastUsed(), first);
    service.resolve(token, new Date(t0.getTime() + 10 * 60_000));
    assert.notEqual(lastUsed(), first);
  });

  it("requires a label and caps the number of tokens", () => {
    const { service } = fixture();
    assert.throws(() => service.mint("admin", { label: "  ", expiresInDays: null }), /name/);
    for (let i = 0; i < MAX_API_TOKENS; i += 1) service.mint("admin", { label: `t${i}`, expiresInDays: null });
    assert.throws(() => service.mint("admin", { label: "one more", expiresInDays: null }), /Revoke one first/);
  });
});
