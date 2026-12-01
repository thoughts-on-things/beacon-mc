import test from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { createSetupDraft, isFieldActive, setupDraftToConfig, setupHasErrors, validateSetup } from "./setup-model.js";

test("setup draft defaults the project directory to ~/.beacon", () => {
  const draft = createSetupDraft({});
  assert.equal(draft.dir, join(homedir(), ".beacon"));
  assert.equal(draft.instanceName, "beacon");
  assert.equal(draft.mcImage, "itzg/minecraft-server:java25");
  assert.equal(draft.mcVersion, "26.3");
});

test("setup draft derives an instance name and tailscale hostname from the project directory", () => {
  const draft = createSetupDraft({ dir: "/srv/beacons/Friends SMP!" });

  assert.equal(draft.instanceName, "friends-smp");
  assert.equal(draft.tailscaleHostname, "friends-smp");
});

test("setup draft validates required auth and web fields", () => {
  const draft = createSetupDraft({
    dir: "/tmp/beacon",
    appUrl: "http://mc.example.test",
    tailscaleAuthKey: "",
  });

  const errors = validateSetup(draft);

  assert.equal(errors.appUrl, "Public web URL must use https.");
  assert.equal(errors.tailscaleAuthKey, "Tailscale auth key is required.");
  assert.equal(setupHasErrors(errors), true);
});

test("custom ingress mode does not require Tailscale credentials", () => {
  const draft = createSetupDraft({
    dir: "/tmp/beacon",
    ingressMode: "custom",
    appUrl: "https://friends.beacon-mc.io",
    acmeEmail: "ops@beacon-mc.io",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
    tailscaleAuthKey: "",
    tailscaleHostname: "",
  });

  const errors = validateSetup(draft);

  assert.equal(errors.tailscaleAuthKey, undefined);
  assert.equal(errors.tailscaleHostname, undefined);
  assert.equal(setupHasErrors(errors), false);
});

test("custom ingress mode requires an ACME email so Caddy can register ZeroSSL fallback", () => {
  const draft = createSetupDraft({
    dir: "/tmp/beacon",
    ingressMode: "custom",
    appUrl: "https://friends.beacon-mc.io",
    acmeEmail: "",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
  });

  assert.equal(validateSetup(draft).acmeEmail, "ACME contact email is required.");
});

test("tailscale mode ignores the ACME email field", () => {
  const draft = createSetupDraft({
    dir: "/tmp/beacon",
    appUrl: "https://mc.example.test",
    tailscaleAuthKey: "tskey-auth-test",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
    acmeEmail: "",
  });

  assert.equal(validateSetup(draft).acmeEmail, undefined);
});

test("ACME email must look like an email address in custom mode", () => {
  const draft = createSetupDraft({
    dir: "/tmp/beacon",
    ingressMode: "custom",
    appUrl: "https://friends.beacon-mc.io",
    acmeEmail: "not-an-email",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
  });

  assert.equal(validateSetup(draft).acmeEmail, "ACME contact email must look like name@domain.tld.");
});

test("invalid ingress mode is rejected", () => {
  const draft = createSetupDraft({
    dir: "/tmp/beacon",
    appUrl: "https://mc.example.test",
    ingressMode: "wat" as never,
    tailscaleAuthKey: "tskey-auth-test",
  });

  assert.equal(validateSetup(draft).ingressMode, "Ingress mode must be tailscale, custom, or local.");
});

test("Minecraft image must use an explicit non-latest tag or digest", () => {
  for (const mcImage of ["itzg/minecraft-server", "itzg/minecraft-server:latest"]) {
    const draft = createSetupDraft({
      dir: "/tmp/beacon",
      appUrl: "https://mc.example.test",
      tailscaleAuthKey: "tskey-auth-test",
      mcVersion: "26.1.2",
      mcImage,
    });

    assert.equal(validateSetup(draft).mcImage, "Minecraft image must include an explicit non-latest tag or digest.");
  }
});

test("Minecraft version must be an explicit release", () => {
  for (const mcVersion of ["LATEST", "snapshot", "1.21.4-rc.1", "1.21.bogus"]) {
    const draft = createSetupDraft({
      dir: "/tmp/beacon",
      appUrl: "https://mc.example.test",
      tailscaleAuthKey: "tskey-auth-test",
      mcImage: "itzg/minecraft-server:java25",
      mcVersion,
    });

    assert.equal(validateSetup(draft).mcVersion, "Minecraft version must be an explicit release like 26.3.");
  }
});

test("Beacon release must be a concrete version, not latest", () => {
  for (const beaconVersion of ["latest", "LATEST", "snapshot", "main"]) {
    const draft = createSetupDraft({
      dir: "/tmp/beacon",
      appUrl: "https://mc.example.test",
      tailscaleAuthKey: "tskey-auth-test",
      mcImage: "itzg/minecraft-server:java25",
      mcVersion: "26.1.2",
      beaconVersion,
    });

    assert.equal(validateSetup(draft).beaconVersion, "Beacon release must be a concrete version like 1.2.0 (not `latest`).");
  }

  const pinned = createSetupDraft({
    dir: "/tmp/beacon",
    appUrl: "https://mc.example.test",
    tailscaleAuthKey: "tskey-auth-test",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
    beaconVersion: "0.23.0",
  });
  assert.equal(validateSetup(pinned).beaconVersion, undefined);
});

test("setup draft converts clean tailscale form data to init config", () => {
  const draft = createSetupDraft({
    dir: "/tmp/beacon",
    appUrl: "https://mc.example.test",
    adminUsername: "luis",
    instanceName: "survival",
    tailscaleAuthKey: "tskey-auth-test",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
    mcPort: "25566",
    memory: "4096m",
    publicHost: "play.example.test",
  });

  const config = setupDraftToConfig(draft);

  assert.equal(config.ingressMode, "tailscale");
  assert.equal(config.appUrl, "https://mc.example.test");
  assert.equal(config.adminUsername, "luis");
  assert.equal(config.instanceName, "survival");
  assert.equal(config.tailscaleAuthKey, "tskey-auth-test");
  assert.equal(config.mcImage, "itzg/minecraft-server:java25");
  assert.equal(config.mcVersion, "26.1.2");
  assert.equal(config.mcPort, "25566");
  assert.equal(config.memory, "4096M");
  assert.equal(config.publicHost, "play.example.test");
});

test("setup draft converts a local-mode draft to a localhost config with no credentials", () => {
  const draft = createSetupDraft({
    dir: "/tmp/beacon",
    ingressMode: "local",
    adminUsername: "luis",
    instanceName: "home",
    // Stray values from a mode switch must not survive into local config.
    appUrl: "https://mc.example.test",
    tailscaleAuthKey: "tskey-auth-test",
    acmeEmail: "ops@example.com",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
  });

  const config = setupDraftToConfig(draft);

  assert.equal(config.ingressMode, "local");
  assert.equal(config.appUrl, "http://localhost:3000");
  assert.equal(config.tailscaleAuthKey, "");
  assert.equal(config.acmeEmail, "");
});

test("local mode skips the public URL, Tailscale, and ACME fields", () => {
  const draft = createSetupDraft({ dir: "/tmp/beacon", ingressMode: "local" });

  assert.equal(isFieldActive(draft, "appUrl"), false);
  assert.equal(isFieldActive(draft, "tailscaleAuthKey"), false);
  assert.equal(isFieldActive(draft, "tailscaleHostname"), false);
  assert.equal(isFieldActive(draft, "acmeEmail"), false);
  assert.equal(isFieldActive(draft, "adminUsername"), true);
});

test("setup draft drops the Tailscale auth key when converting a custom-mode draft", () => {
  const draft = createSetupDraft({
    dir: "/tmp/beacon",
    ingressMode: "custom",
    appUrl: "https://friends.beacon-mc.io",
    acmeEmail: "ops@beacon-mc.io",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
    tailscaleAuthKey: "tskey-auth-test",
  });

  const config = setupDraftToConfig(draft);

  assert.equal(config.ingressMode, "custom");
  assert.equal(config.tailscaleAuthKey, "");
  assert.equal(config.acmeEmail, "ops@beacon-mc.io");
});

test("setup draft drops the ACME email when converting a tailscale-mode draft", () => {
  const draft = createSetupDraft({
    dir: "/tmp/beacon",
    appUrl: "https://mc.example.test",
    acmeEmail: "ops@example.com",
    tailscaleAuthKey: "tskey-auth-test",
    mcImage: "itzg/minecraft-server:java25",
    mcVersion: "26.1.2",
  });

  assert.equal(setupDraftToConfig(draft).acmeEmail, "");
});
