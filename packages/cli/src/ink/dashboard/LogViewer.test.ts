import assert from "node:assert/strict";
import test from "node:test";
import { parseDockerComposeLine } from "./LogViewer.js";

test("parseDockerComposeLine extracts the service prefix from docker compose output", () => {
  assert.deepEqual(parseDockerComposeLine("minecraft  | [11:23:45 INFO]: Starting Paper..."), {
    service: "minecraft",
    text: "[11:23:45 INFO]: Starting Paper...",
  });
  assert.deepEqual(parseDockerComposeLine("admin-rpc  | listening on :8080"), {
    service: "admin-rpc",
    text: "listening on :8080",
  });
});

test("parseDockerComposeLine falls back to 'stack' when there is no service prefix", () => {
  assert.deepEqual(parseDockerComposeLine("plain line"), {
    service: "stack",
    text: "plain line",
  });
  assert.deepEqual(parseDockerComposeLine("| no prefix"), {
    service: "stack",
    text: "no prefix",
  });
});

test("parseDockerComposeLine handles tight spacing without a leading pad space", () => {
  assert.deepEqual(parseDockerComposeLine("web|hello"), {
    service: "web",
    text: "hello",
  });
});
