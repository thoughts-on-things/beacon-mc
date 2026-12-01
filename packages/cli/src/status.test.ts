import assert from "node:assert/strict";
import test from "node:test";
import { parseComposePsJson, requiredServiceReports } from "./status.js";

test("parseComposePsJson accepts Docker Compose JSON arrays", () => {
  const services = parseComposePsJson(
    JSON.stringify([
      {
        Service: "minecraft",
        Name: "minecraft",
        State: "running",
        Health: "healthy",
        Status: "Up 2 minutes (healthy)",
      },
    ]),
  );

  assert.deepEqual(services, [
    {
      service: "minecraft",
      name: "minecraft",
      state: "running",
      health: "healthy",
      status: "Up 2 minutes (healthy)",
    },
  ]);
});

test("parseComposePsJson accepts newline-delimited Docker Compose JSON", () => {
  const services = parseComposePsJson(
    [
      JSON.stringify({ Service: "web", Name: "mc-web", State: "running", Health: "", Status: "Up 1 minute" }),
      JSON.stringify({ Service: "admin-rpc", Name: "mc-admin-rpc", State: "exited", Health: "", Status: "Exited" }),
    ].join("\n"),
  );

  assert.equal(services.length, 2);
  assert.equal(services[0]?.service, "web");
  assert.equal(services[0]?.health, "none");
  assert.equal(services[1]?.state, "exited");
});

test("requiredServiceReports flags missing and unhealthy required services", () => {
  const reports = requiredServiceReports(
    [
      { service: "minecraft", name: "minecraft", state: "running", health: "healthy", status: "Up" },
      { service: "admin-rpc", name: "mc-admin-rpc", state: "running", health: "unhealthy", status: "Up" },
      { service: "web", name: "mc-web", state: "running", health: "none", status: "Up" },
    ],
    "tailscale",
  );

  assert.equal(reports.find((service) => service.service === "minecraft")?.ok, true);
  assert.equal(reports.find((service) => service.service === "admin-rpc")?.ok, false);
  assert.equal(reports.find((service) => service.service === "web")?.ok, true);
  assert.equal(reports.find((service) => service.service === "tailscale")?.detail, "not created");
});

test("requiredServiceReports with null ingress skips ingress service check", () => {
  const reports = requiredServiceReports(
    [
      { service: "minecraft", name: "minecraft", state: "running", health: "healthy", status: "Up" },
      { service: "admin-rpc", name: "mc-admin-rpc", state: "running", health: "healthy", status: "Up" },
      { service: "web", name: "mc-web", state: "running", health: "none", status: "Up" },
    ],
    null,
  );

  assert.equal(reports.length, 3);
  assert.ok(reports.every((service) => service.ok));
  assert.ok(!reports.find((service) => service.service === "caddy"));
  assert.ok(!reports.find((service) => service.service === "tailscale"));
});
