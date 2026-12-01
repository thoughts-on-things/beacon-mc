import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildInviteUrl,
  inviteStatus,
  joinInviteGate,
  parseExpiration,
  parseLabel,
  parseMaxUses,
} from "./invite-policy";

describe("invite policy", () => {
  it("bounds max uses to 1..500", () => {
    assert.equal(parseMaxUses("1"), 1);
    assert.equal(parseMaxUses("50"), 50);
    assert.equal(parseMaxUses("0"), null);
    assert.equal(parseMaxUses("501"), null);
    assert.equal(parseMaxUses("not-a-number"), null);
  });

  it("parses finite and never-expiring invites", () => {
    const now = new Date("2026-05-10T00:00:00.000Z");
    assert.equal(parseExpiration("never", now), null);
    assert.equal(parseExpiration("bad", now), undefined);
    assert.equal(
      parseExpiration("7", now)?.toISOString(),
      "2026-05-17T00:00:00.000Z",
    );
  });

  it("trims and bounds labels", () => {
    assert.equal(parseLabel(""), null);
    assert.equal(parseLabel("  "), null);
    assert.equal(parseLabel("Cousin Sam"), "Cousin Sam");
    const long = "x".repeat(200);
    assert.equal(parseLabel(long)?.length, 80);
  });

  it("classifies revoked, used, expired, and active invites", () => {
    const now = new Date("2026-05-10T00:00:00.000Z");
    assert.equal(
      inviteStatus({ revokedAt: now, expiresAt: null, useCount: 0, maxUses: 1 }, now),
      "revoked",
    );
    assert.equal(
      inviteStatus({ revokedAt: null, expiresAt: null, useCount: 1, maxUses: 1 }, now),
      "used",
    );
    assert.equal(
      inviteStatus(
        {
          revokedAt: null,
          expiresAt: new Date("2026-05-09T00:00:00.000Z"),
          useCount: 0,
          maxUses: 1,
        },
        now,
      ),
      "expired",
    );
    assert.equal(
      inviteStatus({ revokedAt: null, expiresAt: null, useCount: 0, maxUses: 1 }, now),
      "active",
    );
  });

  it("builds /join URLs from any base", () => {
    assert.equal(buildInviteUrl("https://mc.test/", "ABC-1234"), "https://mc.test/join?code=ABC-1234");
    assert.equal(buildInviteUrl("https://mc.test", "a b"), "https://mc.test/join?code=a%20b");
  });

  it("evaluates join route code states", () => {
    const now = new Date("2026-05-10T00:00:00.000Z");
    const activeInvite = {
      revokedAt: null,
      expiresAt: null,
      useCount: 0,
      maxUses: 5,
    };

    assert.deepEqual(joinInviteGate("", activeInvite, now), {
      ok: false,
      reason: "missing-code",
    });
    assert.deepEqual(joinInviteGate("tok", null, now), {
      ok: false,
      reason: "not-found",
    });
    assert.deepEqual(
      joinInviteGate("tok", { ...activeInvite, revokedAt: now }, now),
      { ok: false, reason: "revoked" },
    );
    assert.deepEqual(
      joinInviteGate("tok", { ...activeInvite, useCount: 5 }, now),
      { ok: false, reason: "used" },
    );
    assert.deepEqual(
      joinInviteGate(
        "tok",
        { ...activeInvite, expiresAt: new Date("2026-05-09T00:00:00.000Z") },
        now,
      ),
      { ok: false, reason: "expired" },
    );
    assert.deepEqual(joinInviteGate("tok", activeInvite, now), { ok: true });
  });
});
