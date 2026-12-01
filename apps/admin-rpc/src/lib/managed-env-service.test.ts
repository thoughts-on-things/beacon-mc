import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  envArrayToMap,
  getManagedEnv,
  isAllowedEnvKey,
  patchManagedEnv,
  resolveEffectiveType,
  setManagedEnv,
  validateEnvOverrides,
} from "@beacon/shared/managed-env-service";
import { getLoaderById, loaderSwitchEnv } from "@beacon/shared/server-loader";

import { createDb, type DB } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mc-managed-env-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  return {
    db,
    cleanup: () => {
      // Close the SQLite handle before removing the dir: on Windows an open
      // file can't be unlinked, so a lingering connection makes rmSync throw EPERM.
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

test("getManagedEnv returns {} when no row exists yet", () => {
  const { db, cleanup } = withDb();
  try {
    assert.deepEqual(getManagedEnv(db), {});
  } finally {
    cleanup();
  }
});

test("setManagedEnv + getManagedEnv roundtrips a full override map", () => {
  const { db, cleanup } = withDb();
  try {
    setManagedEnv(db, { VERSION: "1.21.5", MOTD: "hi" });
    assert.deepEqual(getManagedEnv(db), { VERSION: "1.21.5", MOTD: "hi" });
  } finally {
    cleanup();
  }
});

test("patchManagedEnv merges incoming keys onto existing values", () => {
  const { db, cleanup } = withDb();
  try {
    setManagedEnv(db, { VERSION: "1.21.4", MOTD: "hi" });
    const merged = patchManagedEnv(db, { VERSION: "1.21.5" });
    assert.deepEqual(merged, { VERSION: "1.21.5", MOTD: "hi" });
    // And the persisted state matches.
    assert.deepEqual(getManagedEnv(db), { VERSION: "1.21.5", MOTD: "hi" });
  } finally {
    cleanup();
  }
});

test("patchManagedEnv empty-string value deletes the key (revert to .env)", () => {
  const { db, cleanup } = withDb();
  try {
    setManagedEnv(db, { VERSION: "1.21.5", MOTD: "hi" });
    patchManagedEnv(db, { VERSION: "" });
    assert.deepEqual(getManagedEnv(db), { MOTD: "hi" });
  } finally {
    cleanup();
  }
});

test("envArrayToMap handles values containing '='", () => {
  const out = envArrayToMap([
    "DB_URL=postgres://user:pass@host:5432/db",
    "FLAG=true",
  ]);
  assert.equal(out["DB_URL"], "postgres://user:pass@host:5432/db");
  assert.equal(out["FLAG"], "true");
});

test("isAllowedEnvKey rejects unknown keys and accepts allowlisted ones", () => {
  assert.equal(isAllowedEnvKey("VERSION"), true);
  assert.equal(isAllowedEnvKey("MOTD"), true);
  // Deliberately not in the allowlist: privileged commands like RCON
  // password must never be settable via the UI.
  assert.equal(isAllowedEnvKey("RCON_PASSWORD"), false);
  assert.equal(isAllowedEnvKey("ADMIN_RPC_TOKEN"), false);
});

test("validateEnvOverrides hard-rejects the protected RCON/EULA keys", () => {
  for (const key of ["EULA", "ENABLE_RCON", "RCON_PASSWORD", "RCON_PORT"]) {
    const out = validateEnvOverrides({ [key]: "x" });
    assert.equal(out.ok, false, `${key} should be rejected`);
    if (out.ok) throw new Error("unreachable");
    assert.deepEqual(out.rejected, [key]);
    assert.match(out.reason, /protected/);
  }
});

test("validateEnvOverrides allows arbitrary non-curated itzg keys (raw editor)", () => {
  // The allowlist is no longer a closed gate: the raw advanced editor
  // is the escape hatch, so unknown-but-valid keys pass.
  assert.equal(validateEnvOverrides({ MAX_TICK_TIME: "60000" }).ok, true);
  assert.equal(validateEnvOverrides({ EXEC_DIRECTLY: "true" }).ok, true);
});

test("validateEnvOverrides rejects syntactically invalid env var names", () => {
  const out = validateEnvOverrides({ "BAD KEY": "x" });
  assert.equal(out.ok, false);
  if (out.ok) throw new Error("unreachable");
  assert.match(out.reason, /invalid env var name/);

  const leadingDigit = validateEnvOverrides({ "1FOO": "x" });
  assert.equal(leadingDigit.ok, false);
});

test("validateEnvOverrides accepts a known TYPE value", () => {
  assert.equal(validateEnvOverrides({ TYPE: "FABRIC" }).ok, true);
  // Clearing the override (revert to .env default) is fine.
  assert.equal(validateEnvOverrides({ TYPE: "" }).ok, true);
});

test("validateEnvOverrides rejects an unknown TYPE value", () => {
  const out = validateEnvOverrides({ TYPE: "SPIGOT" });
  assert.equal(out.ok, false);
  if (out.ok) throw new Error("unreachable");
  assert.deepEqual(out.rejected, ["TYPE"]);
  assert.match(out.reason, /unknown server type/);
});

test("validateEnvOverrides requires explicit Minecraft release VERSION values", () => {
  assert.equal(validateEnvOverrides({ VERSION: "1.21.4" }).ok, true);
  assert.equal(validateEnvOverrides({ VERSION: "26.1.2" }).ok, true);
  assert.equal(validateEnvOverrides({ VERSION: "" }).ok, true);

  for (const version of ["LATEST", "snapshot", "1.21.4-rc.1", "1.21.bogus"]) {
    const out = validateEnvOverrides({ VERSION: version });
    assert.equal(out.ok, false, `${version} should be rejected`);
    if (out.ok) throw new Error("unreachable");
    assert.deepEqual(out.rejected, ["VERSION"]);
    assert.match(out.reason, /explicit Minecraft release/);
  }
});

test("resolveEffectiveType: patch TYPE wins over managed and live env", () => {
  assert.equal(
    resolveEffectiveType(
      { TYPE: "FABRIC" },
      { TYPE: "FORGE" },
      { TYPE: "PAPER" },
    ),
    "FABRIC",
  );
});

test("resolveEffectiveType: falls back to managed, then live env", () => {
  assert.equal(resolveEffectiveType({}, { TYPE: "FORGE" }, { TYPE: "PAPER" }), "FORGE");
  assert.equal(resolveEffectiveType({}, {}, { TYPE: "PAPER" }), "PAPER");
  assert.equal(resolveEffectiveType({}, {}, {}), undefined);
});

test("resolveEffectiveType: clearing TYPE in the patch reverts to the live container", () => {
  // Admin clears the managed TYPE override; the recreate runs whatever
  // the live container runs, NOT the about-to-be-deleted managed value.
  assert.equal(
    resolveEffectiveType({ TYPE: "" }, { TYPE: "FORGE" }, { TYPE: "PAPER" }),
    "PAPER",
  );
});

test("validateEnvOverrides: clearing TYPE alongside a version key validates against the live loader", () => {
  // Post-patch effective type is the live container's PAPER, so a stray
  // FORGE_VERSION in the same patch must still be rejected.
  const effectiveType = resolveEffectiveType(
    { TYPE: "", FORGE_VERSION: "1.21.4-54.0.0" },
    { TYPE: "FORGE" },
    { TYPE: "PAPER" },
  );
  const out = validateEnvOverrides(
    { TYPE: "", FORGE_VERSION: "1.21.4-54.0.0" },
    { effectiveType },
  );
  assert.equal(out.ok, false);
  if (out.ok) throw new Error("unreachable");
  assert.deepEqual(out.rejected, ["FORGE_VERSION"]);
});

test("validateEnvOverrides gates a loader-version key to its loader", () => {
  // FORGE_VERSION while the effective type is Paper: rejected.
  const onPaper = validateEnvOverrides(
    { FORGE_VERSION: "1.21.4-54.0.0" },
    { effectiveType: "PAPER" },
  );
  assert.equal(onPaper.ok, false);
  if (onPaper.ok) throw new Error("unreachable");
  assert.deepEqual(onPaper.rejected, ["FORGE_VERSION"]);

  // FORGE_VERSION alongside TYPE=FORGE in the same patch: accepted.
  assert.equal(
    validateEnvOverrides({ TYPE: "FORGE", FORGE_VERSION: "1.21.4-54.0.0" }).ok,
    true,
  );

  // FORGE_VERSION when the container already runs Forge: accepted via
  // the caller-supplied effective type.
  assert.equal(
    validateEnvOverrides(
      { FORGE_VERSION: "1.21.4-54.0.0" },
      { effectiveType: "FORGE" },
    ).ok,
    true,
  );

  // Clearing a version key is always fine.
  assert.equal(validateEnvOverrides({ FORGE_VERSION: "" }).ok, true);
});

test("validateEnvOverrides enforces numeric ranges on integer keys", () => {
  assert.equal(validateEnvOverrides({ VIEW_DISTANCE: "16" }).ok, true);
  // Boundary values are inclusive.
  assert.equal(validateEnvOverrides({ VIEW_DISTANCE: "3" }).ok, true);
  assert.equal(validateEnvOverrides({ VIEW_DISTANCE: "32" }).ok, true);

  const tooLow = validateEnvOverrides({ VIEW_DISTANCE: "2" });
  assert.equal(tooLow.ok, false);
  if (tooLow.ok) throw new Error("unreachable");
  assert.match(tooLow.reason, /at least 3/);

  const tooHigh = validateEnvOverrides({ OP_PERMISSION_LEVEL: "9" });
  assert.equal(tooHigh.ok, false);
  if (tooHigh.ok) throw new Error("unreachable");
  assert.match(tooHigh.reason, /at most 4/);

  const notNumber = validateEnvOverrides({ MAX_PLAYERS: "lots" });
  assert.equal(notNumber.ok, false);
  if (notNumber.ok) throw new Error("unreachable");
  assert.match(notNumber.reason, /whole number/);

  // A fractional value is not a whole number.
  assert.equal(validateEnvOverrides({ MAX_PLAYERS: "20.5" }).ok, false);
  // Clearing a ranged key is always fine.
  assert.equal(validateEnvOverrides({ VIEW_DISTANCE: "" }).ok, true);
});

test("typed-key validation resolves keys case-insensitively", () => {
  // The raw editor admits any valid name; a lower-case variant of a
  // ranged or loader-version key must still hit its gate.
  assert.equal(validateEnvOverrides({ view_distance: "99999" }).ok, false);
  assert.equal(
    validateEnvOverrides(
      { forge_version: "1.0" },
      { effectiveType: "PAPER" },
    ).ok,
    false,
  );
});

test("a loader switch env patch passes validation against the new type", () => {
  // The patch a Forge → Fabric switch applies: new TYPE, reseeded mods,
  // and every loader-version key cleared. The stale FORGE_VERSION is
  // cleared (empty value), so it must not trip the version-key gate even
  // though the effective loader is now Fabric.
  const env = loaderSwitchEnv(getLoaderById("fabric")!);
  const result = validateEnvOverrides(env, { effectiveType: "FABRIC" });
  assert.equal(result.ok, true);
  // The same patch must also validate for a switch to a plugin loader,
  // where no loader-version key is owned at all.
  assert.equal(
    validateEnvOverrides(loaderSwitchEnv(getLoaderById("paper")!), {
      effectiveType: "PAPER",
    }).ok,
    true,
  );
  // And for Vanilla, whose reseeded mod set is empty.
  const vanilla = loaderSwitchEnv(getLoaderById("vanilla")!);
  assert.equal(vanilla.MODRINTH_PROJECTS, "");
  assert.equal(
    validateEnvOverrides(vanilla, { effectiveType: "VANILLA" }).ok,
    true,
  );
});
