import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  generateCaddyfile,
  generateIngressCompose,
  legacyCustomDomainBeacons,
  type IngressDomain,
} from "./ingress.js";
import { initProject } from "./project.js";
import { writeProjectEnvValue } from "./project.js";
import { rememberProject } from "./project-registry.js";

test("generateCaddyfile produces a valid multi-domain Caddyfile", () => {
  const domains: IngressDomain[] = [
    { domain: "friends.beacon-mc.io", webContainer: "friends-web" },
    { domain: "public.beacon-mc.io", webContainer: "public-web" },
  ];

  const caddyfile = generateCaddyfile(domains, "ops@example.com");

  assert.ok(caddyfile.includes('email "ops@example.com"'));
  assert.ok(caddyfile.includes("friends.beacon-mc.io {"));
  assert.ok(caddyfile.includes("\treverse_proxy friends-web:3000"));
  assert.ok(caddyfile.includes("public.beacon-mc.io {"));
  assert.ok(caddyfile.includes("\treverse_proxy public-web:3000"));
});

test("generateCaddyfile with no domains produces a valid but empty config", () => {
  const caddyfile = generateCaddyfile([], "ops@example.com");

  assert.ok(caddyfile.includes('email "ops@example.com"'));
  assert.ok(!caddyfile.includes("reverse_proxy"));
});

test("generateCaddyfile with empty ACME email still produces valid config", () => {
  const domains: IngressDomain[] = [
    { domain: "mc.example.com", webContainer: "beacon-web" },
  ];

  const caddyfile = generateCaddyfile(domains, "");

  assert.ok(caddyfile.includes('email ""'));
  assert.ok(caddyfile.includes("mc.example.com {"));
  assert.ok(caddyfile.includes("\treverse_proxy beacon-web:3000"));
});

test("generateCaddyfile rejects unsafe BEACON_DOMAIN values", () => {
  assert.throws(
    () => generateCaddyfile([
      { domain: "mc.example.com {\n\trespond hacked", webContainer: "beacon-web" },
    ], "ops@example.com"),
    /Unsafe BEACON_DOMAIN/,
  );

  assert.throws(
    () => generateCaddyfile([
      { domain: "localhost", webContainer: "beacon-web" },
    ], "ops@example.com"),
    /Unsafe BEACON_DOMAIN/,
  );
});

test("generateCaddyfile rejects unsafe WEB_CONTAINER values", () => {
  assert.throws(
    () => generateCaddyfile([
      { domain: "mc.example.com", webContainer: "beacon-web:3000\n\trespond hacked" },
    ], "ops@example.com"),
    /Unsafe WEB_CONTAINER/,
  );
});

test("generateCaddyfile rejects unsafe BEACON_ACME_EMAIL values", () => {
  assert.throws(
    () => generateCaddyfile([
      { domain: "mc.example.com", webContainer: "beacon-web" },
    ], 'ops@example.com"\n}\nmc.example.com {\n\trespond hacked'),
    /Unsafe BEACON_ACME_EMAIL/,
  );
});

test("legacyCustomDomainBeacons lists only per-stack custom-domain beacons", async () => {
  const home = await mkdtemp(join(tmpdir(), "beacon-home-"));
  const registry = join(home, "projects.json");
  const env = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    BEACON_REGISTRY_PATH: process.env.BEACON_REGISTRY_PATH,
  };
  // Isolate the fleet: an empty HOME so defaultProjectDir() (~/.beacon) doesn't
  // pull a real beacon into the registry scan, and a temp registry file.
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.BEACON_REGISTRY_PATH = registry;

  try {
    const sharedDir = await mkdtemp(join(tmpdir(), "beacon-shared-"));
    const legacyDir = await mkdtemp(join(tmpdir(), "beacon-legacy-"));
    const tsDir = await mkdtemp(join(tmpdir(), "beacon-ts-"));

    await initProject({ dir: sharedDir, force: true, ingressMode: "custom", instanceName: "shared", appUrl: "https://a.example.com" });
    await initProject({ dir: legacyDir, force: true, ingressMode: "custom", instanceName: "legacy", appUrl: "https://b.example.com" });
    await initProject({ dir: tsDir, force: true, ingressMode: "tailscale", instanceName: "ts", appUrl: "https://c.example.ts.net" });

    // initProject always scaffolds shared (custom-domain-shared); demote one to
    // the legacy per-stack profile to model a pre-shared-ingress beacon.
    await writeProjectEnvValue(legacyDir, "COMPOSE_PROFILES", "custom-domain");

    await rememberProject(sharedDir, "shared");
    await rememberProject(legacyDir, "legacy");
    await rememberProject(tsDir, "ts");

    // From the shared beacon's perspective, only the legacy per-stack beacon
    // is a 80/443 coexistence hazard.
    assert.deepEqual(await legacyCustomDomainBeacons(sharedDir), ["legacy"]);
    // Excluding the legacy beacon itself leaves no per-stack beacons.
    assert.deepEqual(await legacyCustomDomainBeacons(legacyDir), []);
  } finally {
    process.env.HOME = env.HOME;
    process.env.USERPROFILE = env.USERPROFILE;
    if (env.BEACON_REGISTRY_PATH == null) delete process.env.BEACON_REGISTRY_PATH;
    else process.env.BEACON_REGISTRY_PATH = env.BEACON_REGISTRY_PATH;
  }
});

test("generateIngressCompose produces a valid compose file", () => {
  const compose = generateIngressCompose();

  assert.ok(compose.includes("container_name: beacon-ingress"));
  assert.ok(compose.includes("image: caddy:2-alpine"));
  assert.ok(compose.includes('"80:80/tcp"'));
  assert.ok(compose.includes('"443:443/tcp"'));
  assert.ok(compose.includes("name: beacon-ingress"));
  assert.ok(compose.includes("external: true"));
  assert.ok(compose.includes("caddy-data:"));
  assert.ok(compose.includes("caddy-config:"));
});
