import { test } from "node:test";
import assert from "node:assert/strict";

import { firewallRulesForEnv } from "./firewall.js";

function env(pairs: Record<string, string>): ReadonlyMap<string, string> {
  return new Map(Object.entries(pairs));
}

test("always opens the game TCP port and the voice and Bedrock UDP ports", () => {
  const rules = firewallRulesForEnv(env({}));
  assert.deepEqual(
    rules.map((r) => `${r.port}/${r.protocol}`),
    ["25565/tcp", "24454/udp", "19132/udp"],
  );
});

test("honors MC_HOST_PORT, MC_VOICE_HOST_PORT and MC_BEDROCK_HOST_PORT overrides", () => {
  const rules = firewallRulesForEnv(
    env({
      MC_HOST_PORT: "25570",
      MC_VOICE_HOST_PORT: "24460",
      MC_BEDROCK_HOST_PORT: "19140",
    }),
  );
  assert.deepEqual(
    rules.map((r) => `${r.port}/${r.protocol}`),
    ["25570/tcp", "24460/udp", "19140/udp"],
  );
});

test("falls back to MC_PUBLIC_PORT for the game port", () => {
  const rules = firewallRulesForEnv(env({ MC_PUBLIC_PORT: "25571" }));
  assert.equal(rules[0]?.port, 25571);
});

test("adds dashboard 80/443 for a custom-domain profile", () => {
  const rules = firewallRulesForEnv(env({ COMPOSE_PROFILES: "custom-domain" }));
  const specs = rules.map((r) => `${r.port}/${r.protocol}`);
  assert.ok(specs.includes("80/tcp"));
  assert.ok(specs.includes("443/tcp"));
  // Voice is still present alongside the dashboard ports.
  assert.ok(specs.includes("24454/udp"));
});

test("does not add dashboard ports without the custom-domain profile", () => {
  const rules = firewallRulesForEnv(env({ COMPOSE_PROFILES: "tailscale" }));
  const specs = rules.map((r) => `${r.port}/${r.protocol}`);
  assert.ok(!specs.includes("80/tcp"));
  assert.ok(!specs.includes("443/tcp"));
});

test("ignores an invalid port and uses the default", () => {
  const rules = firewallRulesForEnv(
    env({ MC_VOICE_HOST_PORT: "not-a-port", MC_BEDROCK_HOST_PORT: "0" }),
  );
  assert.equal(rules.find((r) => r.label === "Simple Voice Chat")?.port, 24454);
  assert.equal(rules.find((r) => r.label === "Bedrock crossplay")?.port, 19132);
});
