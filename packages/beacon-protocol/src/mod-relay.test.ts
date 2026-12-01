import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isAllowedModRelayRoute,
  isModRelayProvider,
  modRelayProviderBasePath,
  parseModRelayStatus,
} from "./mod-relay.js";

test("the allowlist admits exactly the calls the provider clients make", () => {
  // Modrinth (see modrinth-client.ts)
  assert.ok(isAllowedModRelayRoute("modrinth", "GET", "/search"));
  assert.ok(isAllowedModRelayRoute("modrinth", "GET", "/project/sodium"));
  assert.ok(isAllowedModRelayRoute("modrinth", "GET", "/project/AANobbMI/version"));
  assert.ok(isAllowedModRelayRoute("modrinth", "GET", "/version/nX1fPAG5"));
  // CurseForge (see curseforge-client.ts)
  assert.ok(isAllowedModRelayRoute("curseforge", "GET", "/mods/search"));
  assert.ok(isAllowedModRelayRoute("curseforge", "GET", "/mods/238222"));
  assert.ok(isAllowedModRelayRoute("curseforge", "GET", "/mods/238222/files"));
  assert.ok(isAllowedModRelayRoute("curseforge", "POST", "/mods/files"));
  assert.ok(isAllowedModRelayRoute("curseforge", "GET", "/categories"));
});

test("the allowlist rejects everything else", () => {
  // Wrong method.
  assert.ok(!isAllowedModRelayRoute("modrinth", "POST", "/search"));
  assert.ok(!isAllowedModRelayRoute("curseforge", "GET", "/mods/files"));
  // Paths outside the contract.
  assert.ok(!isAllowedModRelayRoute("modrinth", "GET", "/user/foo"));
  assert.ok(!isAllowedModRelayRoute("modrinth", "GET", "/project/sodium/members"));
  assert.ok(!isAllowedModRelayRoute("curseforge", "GET", "/mods/238222/description"));
  // Traversal / injection shapes.
  assert.ok(!isAllowedModRelayRoute("modrinth", "GET", "/project/../tag/loader"));
  assert.ok(!isAllowedModRelayRoute("curseforge", "GET", "/mods/238222/files/extra"));
});

test("provider ids and base paths line up with the registry", () => {
  assert.ok(isModRelayProvider("modrinth"));
  assert.ok(isModRelayProvider("curseforge"));
  assert.ok(!isModRelayProvider("evil"));
  assert.equal(modRelayProviderBasePath("modrinth"), "/api/mods/modrinth");
  assert.equal(modRelayProviderBasePath("curseforge"), "/api/mods/curseforge");
});

test("parseModRelayStatus round-trips a valid payload and rejects junk", () => {
  const status = parseModRelayStatus({
    providers: {
      modrinth: { available: true },
      curseforge: { available: false },
    },
  });
  assert.deepEqual(status, {
    providers: {
      modrinth: { available: true },
      curseforge: { available: false },
    },
  });
  assert.equal(parseModRelayStatus(null), null);
  assert.equal(parseModRelayStatus({}), null);
  assert.equal(
    parseModRelayStatus({ providers: { modrinth: { available: true } } }),
    null, // curseforge missing
  );
  assert.equal(
    parseModRelayStatus({
      providers: {
        modrinth: { available: "yes" },
        curseforge: { available: false },
      },
    }),
    null,
  );
});
