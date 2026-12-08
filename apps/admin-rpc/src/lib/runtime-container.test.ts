import assert from "node:assert/strict";
import { test } from "node:test";
import { PUMPKIN_RELEASE } from "@beacon/shared/server-loader";
import { applyRuntimeShape, RUNTIME_CONTAINERS, resolveRuntimeImage } from "./runtime-container.js";

const itzgPayload = () => ({
  Image: "itzg/minecraft-server:java25",
  Env: ["TYPE=PAPER", "UID=1001", "GID=1002", "PATH=/opt/java/bin:/usr/bin", "JAVA_HOME=/opt/java"],
  Entrypoint: RUNTIME_CONTAINERS.itzg.entrypoint,
  Cmd: ["--nogui"],
  WorkingDir: "/data",
  HostConfig: {
    Binds: ["/srv/beacon/data:/data:rw", "/srv/beacon/scripts:/beacon:ro"],
    Mounts: [{ Type: "bind", Source: "/srv/x", Target: "/data" }],
    RestartPolicy: { Name: "unless-stopped" },
  },
});

test("applyRuntimeShape is a no-op within one runtime", () => {
  const payload = itzgPayload();
  assert.equal(applyRuntimeShape(payload, "itzg", "itzg"), payload);
});

test("moving to Pumpkin retargets the data mount and swaps the boot shape", () => {
  const next = applyRuntimeShape(itzgPayload(), "itzg", "pumpkin") as Record<string, any>;
  assert.deepEqual(next.HostConfig.Binds, ["/srv/beacon/data:/pumpkin:rw", "/srv/beacon/scripts:/beacon:ro"]);
  assert.equal(next.HostConfig.Mounts[0].Target, "/pumpkin");
  assert.deepEqual(next.HostConfig.RestartPolicy, { Name: "unless-stopped" });
  assert.deepEqual(next.Entrypoint, ["/usr/local/bin/pumpkin"]);
  assert.deepEqual(next.Cmd, []);
  assert.equal(next.WorkingDir, "/pumpkin");
  // Runs as the owner of ./data, read from the carried-over itzg UID/GID.
  assert.equal(next.User, "1001:1002");
  assert.deepEqual(next.Healthcheck, RUNTIME_CONTAINERS.pumpkin.healthcheck);
  // The old image's PATH and JAVA_HOME don't follow; Beacon's env does.
  assert.deepEqual(next.Env, ["TYPE=PAPER", "UID=1001", "GID=1002"]);
});

test("moving back to itzg restores its entrypoint, mount and default user", () => {
  const pumpkin = applyRuntimeShape(itzgPayload(), "itzg", "pumpkin");
  const back = applyRuntimeShape(pumpkin, "pumpkin", "itzg") as Record<string, any>;
  assert.equal(back.HostConfig.Binds[0], "/srv/beacon/data:/data:rw");
  assert.deepEqual(back.Entrypoint, RUNTIME_CONTAINERS.itzg.entrypoint);
  assert.equal(back.User, "");
});

test("resolveRuntimeImage pins Pumpkin's release", () => {
  const image = resolveRuntimeImage({
    fromRuntime: "itzg",
    toRuntime: "pumpkin",
    currentImage: "itzg/minecraft-server:java25",
    javaImage: undefined,
    mcVersion: PUMPKIN_RELEASE.minecraftVersion,
    loaderKind: "native",
    override: undefined,
  });
  assert.equal(image.image, PUMPKIN_RELEASE.image);
  assert.equal(image.changed, true);
});

test("coming back from Pumpkin resolves from the remembered itzg image", () => {
  const image = resolveRuntimeImage({
    fromRuntime: "pumpkin",
    toRuntime: "itzg",
    currentImage: PUMPKIN_RELEASE.image,
    javaImage: "itzg/minecraft-server:java21",
    mcVersion: "26.3",
    loaderKind: "plugin",
    override: undefined,
  });
  assert.match(image.image, /^itzg\/minecraft-server:/);
  assert.equal(image.changed, true);
  assert.match(image.reason, /back on itzg\/minecraft-server:java21/);
});
