import assert from "node:assert/strict";
import test from "node:test";
import {
  bindsHostHttpPorts,
  diagnosticServiceNames,
  deployFailureLines,
  deploySuccessLines,
  fleetMemoryWarning,
  parseAdminClaimUrl,
  planPullServices,
  resolveMapRenderMemory,
  shouldSyncSharedIngress,
} from "./deploy.js";

test("render memory preserves a pre-rename override", () => {
  const legacyKey = ["BLUE", "MAP_RENDER_MEMORY"].join("");
  assert.equal(resolveMapRenderMemory(new Map([[legacyKey, "3G"]])), "3G");
  assert.equal(
    resolveMapRenderMemory(
      new Map([
        [legacyKey, "3G"],
        ["MAP_RENDER_MEMORY", "2G"],
      ]),
    ),
    "2G",
  );
});

test("bindsHostHttpPorts is true only for legacy per-stack custom-domain beacons", () => {
  // Legacy per-stack: its own caddy service binds host 80/443.
  assert.equal(bindsHostHttpPorts(new Map([["COMPOSE_PROFILES", "custom-domain"]])), true);
  // Shared ingress: beacon-ingress owns 80/443, the beacon binds nothing —
  // so it must NOT run the port self-check (the post-`down` lockup bug).
  assert.equal(bindsHostHttpPorts(new Map([["COMPOSE_PROFILES", "custom-domain-shared"]])), false);
  // Tailscale publishes nothing on 80/443.
  assert.equal(bindsHostHttpPorts(new Map([["COMPOSE_PROFILES", "tailscale"]])), false);
});

test("web upgrade helper does not manage shared ingress host state", () => {
  assert.equal(shouldSyncSharedIngress({ sharedIngress: true }, {}), true);
  assert.equal(
    shouldSyncSharedIngress(
      { sharedIngress: true },
      { BEACON_UPGRADE_STATUS_FILE: "/data/upgrade-status.json" },
    ),
    false,
  );
  assert.equal(
    shouldSyncSharedIngress(
      { sharedIngress: false },
      { BEACON_UPGRADE_STATUS_FILE: "/data/upgrade-status.json" },
    ),
    false,
  );
});

test("fleetMemoryWarning warns when beacons together over-commit the host", () => {
  // Two ~9G beacons on a 16G host: 18G > 90% of 16G → warn.
  const warning = fleetMemoryWarning(
    [
      { name: "survival", footprintMiB: 9000 },
      { name: "creative", footprintMiB: 9000 },
    ],
    16384,
  );
  assert.ok(warning, "expected a warning");
  const text = warning!.join("\n");
  assert.match(text, /2 beacons/);
  assert.match(text, /survival/);
  assert.match(text, /creative/);
});

test("fleetMemoryWarning stays silent when the fleet fits", () => {
  // Two ~6G beacons on a 64G host fit comfortably.
  assert.equal(
    fleetMemoryWarning(
      [
        { name: "a", footprintMiB: 6000 },
        { name: "b", footprintMiB: 6000 },
      ],
      65536,
    ),
    null,
  );
});

test("fleetMemoryWarning ignores a single beacon (can't over-commit a fleet of one)", () => {
  assert.equal(fleetMemoryWarning([{ name: "solo", footprintMiB: 99999 }], 8192), null);
});

test("deploySuccessLines guides operators back to hosted-beacon commands", () => {
  const lines = deploySuccessLines(
    "/srv/beacon",
    new Map([["PUBLIC_APP_URL", "https://mc.example.test"]]),
    "https://mc.example.test/claim?token=first-admin-token",
  ).join("\n");

  assert.match(lines, /Claim admin/i);
  assert.match(lines, /https:\/\/mc\.example\.test\/claim\?token=first-admin-token/);
  assert.match(lines, /https:\/\/mc\.example\.test\/admin/);
  assert.match(lines, /beacon admin --dir \/srv\/beacon/);
  assert.match(lines, /beacon status --dir \/srv\/beacon/);
  assert.match(lines, /\/srv\/beacon\/data/);
  assert.doesNotMatch(lines, /atlas/i);
});

test("parseAdminClaimUrl returns the latest rotated first-admin link", () => {
  const logs = [
    "admin-rpc |   ADMIN CLAIM LINK (one-time, save it now)",
    "admin-rpc |   https://mc.example.test/claim?token=old-token",
    "admin-rpc |   ADMIN CLAIM LINK (one-time, save it now)",
    "admin-rpc |   https://mc.example.test/claim?token=new-token",
  ].join("\n");

  assert.equal(
    parseAdminClaimUrl(logs),
    "https://mc.example.test/claim?token=new-token",
  );
});

test("parseAdminClaimUrl makes older relative claim logs usable", () => {
  assert.equal(
    parseAdminClaimUrl(
      "admin-rpc |   /claim?token=relative-token",
      "https://mc.example.test",
    ),
    "https://mc.example.test/claim?token=relative-token",
  );
});

test("deployFailureLines include service-specific recovery commands", () => {
  const lines = deployFailureLines(
    {
      ok: false,
      services: [
        { service: "minecraft", ok: false, state: "running", health: "unhealthy", detail: "starting" },
        { service: "tailscale", ok: false, state: "exited", health: "none", detail: "auth failed" },
      ],
      probes: [
        { name: "Minecraft status", ok: false, detail: "503" },
        { name: "Web app", ok: false, detail: "connection refused" },
      ],
      blockers: [],
    },
    "/srv/beacon",
  ).join("\n");

  assert.match(lines, /beacon status --dir \/srv\/beacon/);
  assert.match(lines, /beacon logs minecraft --dir \/srv\/beacon/);
  assert.match(lines, /beacon logs tailscale --dir \/srv\/beacon/);
  assert.match(lines, /beacon logs web --dir \/srv\/beacon/);
  assert.match(lines, /TS_AUTHKEY/);
  assert.match(lines, /30-90s/);
});

test("diagnosticServiceNames targets the unhealthy dependency, not blocked dependants", () => {
  assert.deepEqual(
    diagnosticServiceNames({
      ok: false,
      services: [
        { service: "minecraft", ok: true, state: "running", health: "healthy", detail: "Up" },
        { service: "admin-rpc", ok: false, state: "running", health: "unhealthy", detail: "Up (unhealthy)" },
        { service: "web", ok: false, state: "created", health: "none", detail: "Created" },
        { service: "tailscale", ok: false, state: "created", health: "none", detail: "Created" },
      ],
      probes: [],
      blockers: [],
    }),
    ["admin-rpc"],
  );
});

test("diagnosticServiceNames maps failed runtime probes to useful service logs", () => {
  assert.deepEqual(
    diagnosticServiceNames({
      ok: false,
      services: [
        { service: "minecraft", ok: true, state: "running", health: "healthy", detail: "Up" },
        { service: "admin-rpc", ok: true, state: "running", health: "healthy", detail: "Up" },
        { service: "web", ok: true, state: "running", health: "healthy", detail: "Up" },
      ],
      probes: [
        { name: "Minecraft status", ok: false, detail: "503" },
        { name: "Web app", ok: false, detail: "connection refused" },
      ],
      blockers: [],
    }),
    ["admin-rpc", "minecraft", "web"],
  );
});

test("planPullServices pulls only Beacon images, never mutable upstream tags", () => {
  // Full stack: pull exactly the release-overlay services that exist.
  assert.deepEqual(
    planPullServices(["minecraft", "admin-rpc", "web", "atlas", "tailscale"]),
    ["admin-rpc", "web", "atlas"],
  );
  // Profile-disabled atlas drops out.
  assert.deepEqual(
    planPullServices(["minecraft", "admin-rpc", "web", "caddy"]),
    ["admin-rpc", "web"],
  );
  // Unknown service list (compose config failed) degrades to the core pair
  // rather than blocking the deploy — or worse, pulling everything.
  assert.deepEqual(planPullServices(null), ["admin-rpc", "web"]);
});
