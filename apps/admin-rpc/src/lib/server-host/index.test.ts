import assert from "node:assert/strict";
import { test } from "node:test";

import { createServerHost, hostPortFor } from "./index.js";

test("createServerHost defaults to the Docker host", () => {
  const host = createServerHost({ MINECRAFT_CONTAINER: "mc" });
  assert.equal(host.kind, "docker");
  assert.equal(host.name, "mc");
});

test("createServerHost rejects an unknown host", () => {
  assert.throws(
    () => createServerHost({ BEACON_SERVER_HOST: "nomad" }),
    /BEACON_SERVER_HOST=nomad is not a known server host/,
  );
});

test("hostPortFor finds a published port by protocol", () => {
  const snapshot = {
    ports: [
      { protocol: "tcp" as const, serverPort: 24454, hostPort: 1 },
      { protocol: "udp" as const, serverPort: 24454, hostPort: 24460 },
    ],
  };
  assert.equal(hostPortFor(snapshot, "udp", 24454), 24460);
  assert.equal(hostPortFor(snapshot, "udp", 19132), null);
});
