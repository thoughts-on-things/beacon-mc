import assert from "node:assert/strict";
import { test } from "node:test";

import { buildLaunchSpec, serverJoinArgs, windowSizeArgs } from "./launch-spec.js";
import type { ResolvedInstance } from "./types.js";

function instance(over: Partial<ResolvedInstance> = {}): ResolvedInstance {
  return {
    loadout: { id: "lo", name: "X", summary: null },
    minecraft: { version: "1.21.4" },
    versionName: "1.21.4",
    loader: { kind: "fabric", version: "0.16.9" },
    java: { major: 21 },
    artifacts: [],
    mainClass: "net.fabricmc.loader.impl.launch.knot.KnotClient",
    classpath: ["libraries/a.jar", "client.jar"],
    assetIndexId: "19",
    jvmArgs: ["-cp", "${classpath}", "-Djava.library.path=${natives_directory}"],
    gameArgs: [
      "--username",
      "${auth_player_name}",
      "--version",
      "${version_name}",
      "--assetIndex",
      "${assets_index_name}",
    ],
    ...over,
  };
}

test("buildLaunchSpec caps the heap and substitutes ${classpath}/${natives_directory}", () => {
  const spec = buildLaunchSpec({
    resolved: instance(),
    instanceDir: "/inst",
    javaPath: "/jre/21/bin/java",
    maxMemoryMib: 6144,
  });
  assert.equal(spec.jvmArgs[0], "-Xmx6144M");
  const cp = spec.jvmArgs[spec.jvmArgs.indexOf("-cp") + 1];
  assert.equal(cp, "/inst/libraries/a.jar:/inst/client.jar");
  assert.ok(spec.jvmArgs.includes("-Djava.library.path=/inst/natives"));
  assert.equal(spec.mainClass, "net.fabricmc.loader.impl.launch.knot.KnotClient");
});

test("buildLaunchSpec substitutes the identity + version into game args", () => {
  const spec = buildLaunchSpec({
    resolved: instance(),
    instanceDir: "/inst",
    javaPath: "/j",
    identity: { uuid: "u-1", username: "Avenelle", accessToken: "tok" },
  });
  assert.deepEqual(spec.gameArgs, [
    "--username",
    "Avenelle",
    "--version",
    "1.21.4",
    "--assetIndex",
    "19",
  ]);
});

test("buildLaunchSpec honors the Windows ';' classpath separator", () => {
  const spec = buildLaunchSpec({
    resolved: instance(),
    instanceDir: "C:/inst",
    javaPath: "/j",
    classpathSeparator: ";",
  });
  const cp = spec.jvmArgs[spec.jvmArgs.indexOf("-cp") + 1];
  assert.equal(cp, "C:/inst/libraries/a.jar;C:/inst/client.jar");
});

test("buildLaunchSpec falls back to a default player for an offline launch", () => {
  const spec = buildLaunchSpec({ resolved: instance(), instanceDir: "/inst", javaPath: "/j" });
  assert.ok(spec.gameArgs.includes("Player"));
});

test("buildLaunchSpec appends quick-play join args when a server is resolved", () => {
  const spec = buildLaunchSpec({
    resolved: instance({ server: { host: "play.example.com", port: 25565 } }),
    instanceDir: "/inst",
    javaPath: "/j",
  });
  // Default port omitted, so the client still honors an SRV record.
  assert.deepEqual(spec.gameArgs.slice(-2), [
    "--quickPlayMultiplayer",
    "play.example.com",
  ]);

  const explicit = buildLaunchSpec({
    resolved: instance({ server: { host: "play.example.com", port: 25570 } }),
    instanceDir: "/inst",
    javaPath: "/j",
  });
  assert.deepEqual(explicit.gameArgs.slice(-2), [
    "--quickPlayMultiplayer",
    "play.example.com:25570",
  ]);
});

test("buildLaunchSpec leaves the game args untouched without a server", () => {
  const spec = buildLaunchSpec({ resolved: instance(), instanceDir: "/inst", javaPath: "/j" });
  assert.equal(spec.gameArgs.includes("--quickPlayMultiplayer"), false);
  assert.equal(spec.gameArgs.includes("--server"), false);
});

test("buildLaunchSpec appends user JVM args after the resolved ones", () => {
  const spec = buildLaunchSpec({
    resolved: instance(),
    instanceDir: "/inst",
    javaPath: "/j",
    maxMemoryMib: 4096,
    extraJvmArgs: ["-XX:+UseG1GC", "-Dfoo=bar"],
  });
  // Our -Xmx stays first; the user's flags land at the very end.
  assert.equal(spec.jvmArgs[0], "-Xmx4096M");
  assert.deepEqual(spec.jvmArgs.slice(-2), ["-XX:+UseG1GC", "-Dfoo=bar"]);
});

test("buildLaunchSpec applies a custom window size as --width/--height", () => {
  const spec = buildLaunchSpec({
    resolved: instance(),
    instanceDir: "/inst",
    javaPath: "/j",
    windowWidth: 1280,
    windowHeight: 720,
  });
  assert.deepEqual(spec.gameArgs.slice(-4), ["--width", "1280", "--height", "720"]);
});

test("buildLaunchSpec omits window args unless both dimensions are valid", () => {
  const partial = buildLaunchSpec({
    resolved: instance(),
    instanceDir: "/inst",
    javaPath: "/j",
    windowWidth: 1280,
  });
  assert.equal(partial.gameArgs.includes("--width"), false);
});

test("windowSizeArgs requires two positive integers", () => {
  assert.deepEqual(windowSizeArgs(1280, 720), ["--width", "1280", "--height", "720"]);
  assert.deepEqual(windowSizeArgs(undefined, 720), []);
  assert.deepEqual(windowSizeArgs(0, 720), []);
  assert.deepEqual(windowSizeArgs(1280.5, 720), []);
});

test("serverJoinArgs uses --server/--port before 1.20 and quick play from 1.20", () => {
  const server = { host: "play.example.com", port: 25570 };
  assert.deepEqual(serverJoinArgs("1.19.4", server), [
    "--server",
    "play.example.com",
    "--port",
    "25570",
  ]);
  assert.deepEqual(serverJoinArgs("1.20", server), [
    "--quickPlayMultiplayer",
    "play.example.com:25570",
  ]);
  assert.deepEqual(serverJoinArgs("1.21.4", server), [
    "--quickPlayMultiplayer",
    "play.example.com:25570",
  ]);
  // Unparseable versions never reach the spec builder (manifests pin explicit
  // releases), but the safe default is the modern flag.
  assert.deepEqual(serverJoinArgs("snapshot-24w14a", server), [
    "--quickPlayMultiplayer",
    "play.example.com:25570",
  ]);
});
