import assert from "node:assert/strict";
import test from "node:test";
import { createEnvFile, defaultInitConfig, missingRequiredEnv, parseEnvFile } from "./env.js";

test("createEnvFile writes required generated secrets and operator config", () => {
  const config = {
    ...defaultInitConfig(),
    instanceName: "survival",
    appUrl: "https://mc.example.test",
    tailscaleAuthKey: "tskey-test",
    publicHost: "play.example.test",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
  };

  const env = parseEnvFile(createEnvFile(config));

  assert.equal(env.get("PUBLIC_APP_URL"), "https://mc.example.test");
  assert.equal(env.get("BEACON_INSTANCE"), "survival");
  assert.equal(env.get("COMPOSE_PROJECT_NAME"), "survival");
  assert.equal(env.get("MINECRAFT_CONTAINER"), "survival-minecraft");
  assert.equal(env.get("COMPOSE_PROFILES"), "tailscale");
  assert.equal(env.get("TS_AUTHKEY"), "tskey-test");
  assert.equal(env.get("BEACON_DOMAIN"), "");
  assert.equal(env.get("BEACON_ACME_EMAIL"), "");
  assert.equal(env.get("MC_PUBLIC_HOST"), "play.example.test");
  assert.equal(env.get("MC_HOST_PORT"), "25565");
  assert.equal(env.get("MC_PUBLIC_PORT"), "25565");
  assert.equal(env.get("MC_IMAGE"), "itzg/minecraft-server:java25");
  assert.equal(env.get("MC_VERSION"), "26.1.2");
  // Atlas brokers Minecraft login: no per-Beacon Microsoft credentials. The
  // issuer points at the Atlas; the client id/secret are filled by
  // `beacon auth register`, so they start empty.
  assert.equal(env.get("BEACON_AUTH_ISSUER"), "https://beacon-mc.io");
  assert.equal(env.get("BEACON_AUTH_CLIENT_ID"), "");
  assert.equal(env.get("BEACON_AUTH_CLIENT_SECRET"), "");
  assert.equal(env.get("BEACON_SESSION_SECRET")?.length, 64);
  assert.equal(env.get("BEACON_ATLAS_URL"), "https://beacon-mc.io");
  assert.equal(env.get("MC_RCON_PASSWORD")?.length, 48);
  assert.equal(env.get("ADMIN_RPC_TOKEN")?.length, 64);
  // Container memory limits derived from the 4G default heap.
  assert.equal(env.get("MC_MEMORY"), "4G");
  assert.equal(env.get("MC_MEMORY_LIMIT"), "6144m");
  assert.equal(env.get("MAP_RENDER_MEMORY"), "1G");
  assert.equal(env.get("ADMIN_RPC_MEMORY_LIMIT"), "2048m");
  assert.equal(env.get("WEB_MEMORY_LIMIT"), "512m");
  // Opt-in CPU cap: present and unlimited (0) by default.
  assert.equal(env.get("MC_CPU_LIMIT"), "0");
  assert.equal(env.get("MC_SMART_SLEEP_SECONDS"), "60");
  assert.deepEqual(missingRequiredEnv(env), []);
});

test("createEnvFile in custom mode sets the custom-domain-shared profile and derives BEACON_DOMAIN", () => {
  const config = {
    ...defaultInitConfig(),
    ingressMode: "custom" as const,
    instanceName: "creative",
    appUrl: "https://friends.beacon-mc.io",
    acmeEmail: "ops@beacon-mc.io",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
    tailscaleAuthKey: "tskey-should-be-dropped",
  };

  const env = parseEnvFile(createEnvFile(config));

  assert.equal(env.get("COMPOSE_PROFILES"), "custom-domain-shared");
  assert.equal(env.get("MINECRAFT_CONTAINER"), "creative-minecraft");
  assert.equal(env.get("BEACON_DOMAIN"), "friends.beacon-mc.io");
  assert.equal(env.get("BEACON_ACME_EMAIL"), "ops@beacon-mc.io");
  assert.equal(env.get("PUBLIC_APP_URL"), "https://friends.beacon-mc.io");
  assert.equal(env.get("TS_AUTHKEY"), "");
  assert.deepEqual(missingRequiredEnv(env), []);
});

test("createEnvFile in tailscale mode never writes the ACME email even if one was provided", () => {
  // Defends against accidentally leaking an operator inbox into a deployment
  // that doesn't run Caddy and doesn't talk to LE/ZeroSSL.
  const config = {
    ...defaultInitConfig(),
    acmeEmail: "ops@example.com",
    appUrl: "https://mc.example.test",
    tailscaleAuthKey: "tskey-test",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
  };

  assert.equal(parseEnvFile(createEnvFile(config)).get("BEACON_ACME_EMAIL"), "");
});

test("createEnvFile in local mode publishes to localhost and needs no ingress credentials", () => {
  const config = {
    ...defaultInitConfig(),
    ingressMode: "local" as const,
    instanceName: "home",
    // A stray https URL and tailscale key must both be ignored by local mode.
    appUrl: "https://mc.example.test",
    tailscaleAuthKey: "tskey-should-be-dropped",
    acmeEmail: "ops@example.com",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
  };

  const env = parseEnvFile(createEnvFile(config));

  assert.equal(env.get("COMPOSE_PROFILES"), "local");
  assert.equal(env.get("PUBLIC_APP_URL"), "http://localhost:3000");
  assert.equal(env.get("BEACON_WEB_PORT"), "3000");
  assert.equal(env.get("TS_AUTHKEY"), "");
  assert.equal(env.get("BEACON_DOMAIN"), "");
  assert.equal(env.get("BEACON_ACME_EMAIL"), "");
  // Local mode reaches nothing out, so no ingress credential is required.
  assert.deepEqual(missingRequiredEnv(env), []);
});

test("createEnvFile bakes TS_USERSPACE from the create host platform", () => {
  const config = {
    ...defaultInitConfig(),
    appUrl: "https://mc.example.test",
    tailscaleAuthKey: "tskey-test",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
  };

  // Linux hosts run kernel networking (the CLI also layers the kernel overlay).
  assert.equal(parseEnvFile(createEnvFile(config, "linux")).get("TS_USERSPACE"), "false");
  // Docker Desktop hosts can't expose /dev/net/tun, so they run userspace.
  assert.equal(parseEnvFile(createEnvFile(config, "darwin")).get("TS_USERSPACE"), "true");
  assert.equal(parseEnvFile(createEnvFile(config, "win32")).get("TS_USERSPACE"), "true");
});

test("missingRequiredEnv in local mode requires no ingress credentials", () => {
  const env = parseEnvFile("COMPOSE_PROFILES=local\nMC_RCON_PASSWORD=abc\n");

  const missing = missingRequiredEnv(env);

  assert.ok(!missing.includes("TS_AUTHKEY"));
  assert.ok(!missing.includes("BEACON_DOMAIN"));
  assert.ok(!missing.includes("BEACON_ACME_EMAIL"));
});

test("missingRequiredEnv requires TS_AUTHKEY and explicit MC config in the default mode", () => {
  const env = parseEnvFile("MC_RCON_PASSWORD=abc\nADMIN_RPC_TOKEN=\n");

  assert.deepEqual(missingRequiredEnv(env), [
    "ADMIN_RPC_TOKEN",
    "BEACON_SESSION_SECRET",
    "BEACON_AUTH_ISSUER",
    "PUBLIC_APP_URL",
    "BOOTSTRAP_ADMIN_USERNAME",
    "MC_IMAGE",
    "MC_VERSION",
    "TS_AUTHKEY",
  ]);
});

test("missingRequiredEnv requires BEACON_DOMAIN and BEACON_ACME_EMAIL in legacy custom-domain mode", () => {
  const env = parseEnvFile("COMPOSE_PROFILES=custom-domain\nMC_RCON_PASSWORD=abc\n");

  const missing = missingRequiredEnv(env);

  assert.ok(missing.includes("BEACON_DOMAIN"));
  assert.ok(missing.includes("BEACON_ACME_EMAIL"));
  assert.ok(!missing.includes("TS_AUTHKEY"));
});

test("missingRequiredEnv requires BEACON_DOMAIN but NOT BEACON_ACME_EMAIL in custom-domain-shared mode", () => {
  const env = parseEnvFile("COMPOSE_PROFILES=custom-domain-shared\nMC_RCON_PASSWORD=abc\n");

  const missing = missingRequiredEnv(env);

  assert.ok(missing.includes("BEACON_DOMAIN"));
  assert.ok(!missing.includes("BEACON_ACME_EMAIL"));
  assert.ok(!missing.includes("TS_AUTHKEY"));
});
