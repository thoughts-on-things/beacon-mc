import { test } from "node:test";
import assert from "node:assert/strict";

import {
  deriveContainerEnv,
  envArrayToMap,
  resolveEffectiveVersion,
  validateEnvOverrides,
} from "./managed-env-service.js";

// deriveContainerEnv is the recreate's env builder: declared state in,
// container env out. The invariant under test everywhere here: a key that
// isn't declared (and isn't outside Beacon's managed namespace) does NOT
// survive from the previous container.

test("deriveContainerEnv applies declared values over the base", () => {
  const env = envArrayToMap(
    deriveContainerEnv(
      ["PATH=/usr/bin", "TYPE=PAPER", "VERSION=1.21.1"],
      { TYPE: "FABRIC", VERSION: "1.21.4", MOTD: "hi" },
    ),
  );
  assert.equal(env.TYPE, "FABRIC");
  assert.equal(env.VERSION, "1.21.4");
  assert.equal(env.MOTD, "hi");
  // Non-managed env (image/OS) passes through untouched.
  assert.equal(env.PATH, "/usr/bin");
});

test("deriveContainerEnv removes managed keys the declared state omits", () => {
  // The old merge-onto-inherited-env approach kept MOTD=old forever once it
  // had ever been applied; the derivation must actually drop it.
  const env = envArrayToMap(
    deriveContainerEnv(
      ["MOTD=old", "TYPE=PAPER", "PATH=/usr/bin"],
      { TYPE: "PAPER" },
    ),
  );
  assert.equal("MOTD" in env, false);
  assert.equal(env.TYPE, "PAPER");
  assert.equal(env.PATH, "/usr/bin");
});

test("deriveContainerEnv drops stale world-generation keys", () => {
  // World A's SEED/GENERATOR_SETTINGS must not leak into the recreate that
  // generates world B. The overlay re-declares them when generation needs
  // them; otherwise they're gone.
  const env = envArrayToMap(
    deriveContainerEnv(
      ["SEED=123", "LEVEL_TYPE=FLAT", "GENERATOR_SETTINGS={}", "LEVEL=alpha"],
      { LEVEL: "beta", TYPE: "PAPER" },
    ),
  );
  assert.equal("SEED" in env, false);
  assert.equal("LEVEL_TYPE" in env, false);
  assert.equal("GENERATOR_SETTINGS" in env, false);
  assert.equal(env.LEVEL, "beta");
});

test("deriveContainerEnv always carries protected keys forward", () => {
  // EULA + the RCON channel are compose-owned control plane: no settings
  // path may write them, so they must never be stripped — even when the
  // last-applied cache (ancient bad data) claims to have managed them.
  const env = envArrayToMap(
    deriveContainerEnv(
      ["EULA=TRUE", "RCON_PASSWORD=secret", "ENABLE_RCON=true"],
      { TYPE: "PAPER" },
      ["EULA", "RCON_PASSWORD"],
    ),
  );
  assert.equal(env.EULA, "TRUE");
  assert.equal(env.RCON_PASSWORD, "secret");
  assert.equal(env.ENABLE_RCON, "true");
});

test("deriveContainerEnv drops previously-applied raw-editor keys no longer declared", () => {
  // CUSTOM_FLAG isn't on the settings allowlist (raw-editor key), so only the
  // last-applied cache knows Beacon set it. Once it leaves the declared
  // state, it leaves the container.
  const env = envArrayToMap(
    deriveContainerEnv(
      ["CUSTOM_FLAG=on", "OTHER_TOOL=keep"],
      { TYPE: "PAPER" },
      ["CUSTOM_FLAG"],
    ),
  );
  assert.equal("CUSTOM_FLAG" in env, false);
  // Unmanaged keys Beacon never applied stay.
  assert.equal(env.OTHER_TOOL, "keep");
});

test("deriveContainerEnv strips BEACON_* pseudo-keys from the base", () => {
  const env = envArrayToMap(
    deriveContainerEnv(["BEACON_JAVA_VERSION=21"], { TYPE: "PAPER" }),
  );
  assert.equal("BEACON_JAVA_VERSION" in env, false);
});

test("deriveContainerEnv re-pins enforced invariants from the declared side", () => {
  const env = envArrayToMap(
    deriveContainerEnv(
      ["ONLINE_MODE=FALSE", "ENABLE_WHITELIST=FALSE"],
      { ONLINE_MODE: "TRUE", ENABLE_WHITELIST: "TRUE", TYPE: "PAPER" },
    ),
  );
  assert.equal(env.ONLINE_MODE, "TRUE");
  assert.equal(env.ENABLE_WHITELIST, "TRUE");
});

test("deriveContainerEnv never writes a protected key from the managed map", () => {
  // Protected keys are compose's in both directions: carried forward from
  // the base, and ignored if stale data ever lands one in the cache —
  // otherwise a bad cache row would override RCON config on every recreate.
  const out = deriveContainerEnv(
    ["EULA=TRUE", "RCON_PASSWORD=compose-secret", "PATH=/usr/bin"],
    { RCON_PASSWORD: "stale-cache-value", MOTD: "hi" },
  );
  assert.ok(out.includes("RCON_PASSWORD=compose-secret"));
  assert.ok(!out.includes("RCON_PASSWORD=stale-cache-value"));
  assert.ok(out.includes("EULA=TRUE"));
  assert.ok(out.includes("MOTD=hi"));
});

test("validateEnvOverrides rejects NeoForge builds from a different Minecraft family", () => {
  const result = validateEnvOverrides(
    {
      TYPE: "NEOFORGE",
      VERSION: "1.21.1",
      NEOFORGE_VERSION: "26.1.2.75",
    },
    { effectiveType: "NEOFORGE", effectiveVersion: "1.21.1" },
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.rejected, ["NEOFORGE_VERSION"]);
  assert.match(result.reason, /does not match Minecraft 1\.21\.1/);
});

test("validateEnvOverrides accepts a NeoForge build that matches the Minecraft family", () => {
  assert.deepEqual(
    validateEnvOverrides(
      {
        TYPE: "NEOFORGE",
        VERSION: "1.21.1",
        NEOFORGE_VERSION: "21.1.206",
      },
      { effectiveType: "NEOFORGE", effectiveVersion: "1.21.1" },
    ),
    { ok: true },
  );
});

test("validateEnvOverrides matches year-based NeoForge builds on the padded version", () => {
  const accepts = (version: string, build: string) =>
    validateEnvOverrides(
      { TYPE: "NEOFORGE", VERSION: version, NEOFORGE_VERSION: build },
      { effectiveType: "NEOFORGE", effectiveVersion: version },
    );
  assert.deepEqual(accepts("26.1.2", "26.1.2.112"), { ok: true });
  assert.deepEqual(accepts("26.2", "26.2.0.88"), { ok: true });
  assert.deepEqual(accepts("26.3", "26.3.0.33-beta"), { ok: true });

  // A patch release's build is not a build for the base drop.
  const result = accepts("26.1", "26.1.2.112");
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.rejected, ["NEOFORGE_VERSION"]);
  assert.match(result.reason, /use a 26\.1\.0\.x NeoForge build/);
});

test("validateEnvOverrides checks Forge values that declare a Minecraft version", () => {
  const result = validateEnvOverrides(
    {
      TYPE: "FORGE",
      VERSION: "1.21.1",
      FORGE_VERSION: "1.20.1-47.4.0",
    },
    { effectiveType: "FORGE", effectiveVersion: "1.21.1" },
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.rejected, ["FORGE_VERSION"]);
  assert.match(result.reason, /declares Minecraft 1\.20\.1/);
});

test("validateEnvOverrides allows Minecraft-independent Fabric loader versions", () => {
  assert.deepEqual(
    validateEnvOverrides(
      {
        TYPE: "FABRIC",
        VERSION: "1.21.1",
        FABRIC_LOADER_VERSION: "0.16.14",
      },
      { effectiveType: "FABRIC", effectiveVersion: "1.21.1" },
    ),
    { ok: true },
  );
});

test("resolveEffectiveVersion follows patch, managed, then live", () => {
  assert.equal(
    resolveEffectiveVersion(
      { VERSION: "1.21.1" },
      { VERSION: "1.20.1" },
      {},
    ),
    "1.21.1",
  );
  assert.equal(
    resolveEffectiveVersion(
      { VERSION: "" },
      { VERSION: "1.20.1" },
      { VERSION: "26.1.2" },
    ),
    "26.1.2",
  );
  assert.equal(
    resolveEffectiveVersion(
      {},
      { VERSION: "1.20.1" },
      { VERSION: "26.1.2" },
    ),
    "1.20.1",
  );
});
