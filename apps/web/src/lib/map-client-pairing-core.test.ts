import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "@beacon/shared/db";

import {
  buildVantageDeepLink,
  createMapClientPairingService,
  MapClientPairingPolicyError,
  mintVantagePairingLink,
} from "./map-client-pairing-core.js";

function fixture() {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE user (id TEXT PRIMARY KEY NOT NULL);
    CREATE TABLE user_profile (user_id TEXT PRIMARY KEY NOT NULL, status TEXT NOT NULL);
    CREATE TABLE map_client_token (
      id TEXT PRIMARY KEY NOT NULL, token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL, client_id TEXT, label TEXT,
      last_seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX map_client_token_user_client_unique
      ON map_client_token(user_id, client_id) WHERE client_id IS NOT NULL;
    CREATE TABLE map_client_pairing_code (
      code_hash TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
  `);
  sqlite.prepare("INSERT INTO user VALUES (?)").run("user-1");
  sqlite.prepare("INSERT INTO user_profile VALUES (?, ?)").run("user-1", "approved");
  const db = drizzle(sqlite, { schema });
  return { sqlite, service: createMapClientPairingService(db) };
}

describe("map client pairing", () => {
  it("puts only the endpoint and ephemeral code in the deep link", () => {
    const link = buildVantageDeepLink("https://play.example.test/", "short-lived-code");
    const url = new URL(link);
    assert.equal(url.protocol, "vantage:");
    assert.equal(url.hostname, "connect");
    assert.equal(url.searchParams.get("host"), "https://play.example.test/map-stream/");
    assert.equal(url.searchParams.get("code"), "short-lived-code");
    assert.deepEqual([...url.searchParams.keys()], ["host", "code"]);
  });

  it("validates the public endpoint before persisting a pairing code", () => {
    let created = false;
    assert.throws(
      () =>
        mintVantagePairingLink("http://public.example.test", () => {
          created = true;
          return { code: "unused" };
        }),
      /HTTPS/,
    );
    assert.equal(created, false);
  });

  it("redeems a short-lived code once and stores only hashes", () => {
    const { sqlite, service } = fixture();
    const now = new Date("2026-08-24T12:00:00Z");
    const pair = service.create("user-1", now);
    const redeemed = service.redeem(pair.code, "device-1", "Vantage Desktop", now);
    assert.ok(redeemed?.token);
    assert.equal(service.redeem(pair.code, "device-1", "Vantage Desktop", now), null);
    assert.equal(
      (sqlite.prepare("SELECT count(*) AS n FROM map_client_pairing_code").get() as { n: number }).n,
      0,
    );
    const row = sqlite.prepare("SELECT token_hash, client_id, label FROM map_client_token").get() as Record<string, unknown>;
    assert.notEqual(row.token_hash, redeemed.token);
    assert.equal(row.client_id, "device-1");
    assert.equal(row.label, "Vantage Desktop");
  });

  it("refuses an expired code and consumes a code for a demoted member", () => {
    const { sqlite, service } = fixture();
    const now = new Date("2026-08-24T12:00:00Z");
    const expired = service.create("user-1", now).code;
    assert.equal(service.redeem(expired, "device-1", "Desktop", new Date(now.getTime() + 121_000)), null);

    const demoted = service.create("user-1", now).code;
    sqlite.prepare("UPDATE user_profile SET status = 'pending'").run();
    assert.equal(service.redeem(demoted, "device-1", "Desktop", now), null);
    sqlite.prepare("UPDATE user_profile SET status = 'approved'").run();
    assert.equal(service.redeem(demoted, "device-1", "Desktop", now), null);
  });

  it("rotates the same device without consuming another slot", () => {
    const { sqlite, service } = fixture();
    const now = new Date("2026-08-24T12:00:00Z");
    const first = service.redeem(service.create("user-1", now).code, "device-1", "Old", now)!;
    const second = service.redeem(service.create("user-1", now).code, "device-1", "New", now)!;
    assert.notEqual(second.token, first.token);
    assert.equal(
      (sqlite.prepare("SELECT count(*) AS n FROM map_client_token").get() as { n: number }).n,
      1,
    );
    assert.equal(
      (sqlite.prepare("SELECT label FROM map_client_token").get() as { label: string }).label,
      "New",
    );
  });

  it("consumes a code even when the device limit rejects redemption", () => {
    const { sqlite, service } = fixture();
    const now = new Date("2026-08-24T12:00:00Z");
    const insert = sqlite.prepare(`
      INSERT INTO map_client_token
        (id, token_hash, user_id, client_id, label, last_seen_at, expires_at, created_at)
      VALUES (?, ?, 'user-1', ?, 'Desktop', ?, ?, ?)
    `);
    for (let index = 0; index < 10; index += 1) {
      insert.run(`id-${index}`, `hash-${index}`, `device-${index}`, now.getTime(), now.getTime() + 60_000, now.getTime());
    }
    const pair = service.create("user-1", now);
    assert.throws(
      () => service.redeem(pair.code, "new-device", "Desktop", now),
      MapClientPairingPolicyError,
    );
    assert.equal(service.redeem(pair.code, "new-device", "Desktop", now), null);
  });

  it("validates public redemption fields before touching the database", () => {
    const { service } = fixture();
    const pair = service.create("user-1");
    for (const clientId of ["", "space here", "../device", "x".repeat(129)]) {
      assert.throws(() => service.redeem(pair.code, clientId, "Desktop"));
    }
  });
});
