import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeModConfigFiles } from "./mod-config-writer.js";

const VOICE_ENV = { TYPE: "PAPER", MODRINTH_PROJECTS: "simple-voice-chat:v1" };

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "mod-cfg-"));
}

test("writes the built-in voice config to the plugin path for Paper", async () => {
  const dataDir = await tempDir();
  const written = await writeModConfigFiles({ dataDir, env: VOICE_ENV });
  const path = join(dataDir, "plugins", "voicechat", "voicechat-server.properties");
  assert.deepEqual(written, [path]);
  const body = await readFile(path, "utf8");
  assert.match(body, /^port=24454$/m);
  assert.match(body, /^bind_address=\*$/m);
});

test("writes the voice config under config/ for a Fabric server", async () => {
  const dataDir = await tempDir();
  const written = await writeModConfigFiles({
    dataDir,
    env: { TYPE: "FABRIC", MODRINTH_PROJECTS: "simple-voice-chat:v1" },
  });
  assert.deepEqual(written, [
    join(dataDir, "config", "voicechat", "voicechat-server.properties"),
  ]);
});

test("pins voice_host only when a public host is given", async () => {
  const withHost = await tempDir();
  const [a] = await writeModConfigFiles({
    dataDir: withHost,
    env: VOICE_ENV,
    publicHost: "play.example.com",
    publicPort: 24454,
  });
  assert.match(await readFile(a!, "utf8"), /^voice_host=play\.example\.com:24454$/m);

  const noHost = await tempDir();
  const [b] = await writeModConfigFiles({ dataDir: noHost, env: VOICE_ENV });
  assert.doesNotMatch(await readFile(b!, "utf8"), /^voice_host=/m);
});

test("merges into an existing file, preserving operator tuning", async () => {
  const dataDir = await tempDir();
  const dir = join(dataDir, "plugins", "voicechat");
  await mkdir(dir, { recursive: true });
  const file = join(dir, "voicechat-server.properties");
  await writeFile(
    file,
    ["port=11111", "max_voice_distance=48", "# operator note", "enable_groups=true", ""].join("\n"),
    "utf8",
  );

  await writeModConfigFiles({ dataDir, env: VOICE_ENV });
  const body = await readFile(file, "utf8");
  assert.match(body, /^port=24454$/m);
  assert.doesNotMatch(body, /^port=11111$/m);
  assert.match(body, /^max_voice_distance=48$/m);
  assert.match(body, /^# operator note$/m);
  assert.match(body, /^enable_groups=true$/m);
});

test("materializes dashboard-managed voice settings without shadowing network keys", async () => {
  const dataDir = await tempDir();
  const dir = join(dataDir, "plugins", "voicechat");
  await mkdir(dir, { recursive: true });
  const file = join(dir, "voicechat-server.properties");
  await writeFile(
    file,
    [
      "port=11111",
      "voice_host=bad.example.com:11111",
      "max_voice_distance=48",
      "enable_groups=true",
      "",
    ].join("\n"),
    "utf8",
  );

  await writeModConfigFiles({
    dataDir,
    env: VOICE_ENV,
    publicHost: "play.example.com",
    publicPort: 24460,
    modConfig: [
      {
        slug: "simple-voice-chat",
        path: "voicechat/voicechat-server.properties",
        format: "properties",
        values: {
          port: "11111",
          voice_host: "bad.example.com:11111",
          max_voice_distance: "64",
          enable_groups: "false",
          force_voice_chat: "true",
        },
      },
    ],
  });
  const body = await readFile(file, "utf8");
  assert.match(body, /^port=24454$/m);
  assert.match(body, /^voice_host=play\.example\.com:24460$/m);
  assert.match(body, /^max_voice_distance=64$/m);
  assert.match(body, /^enable_groups=false$/m);
  assert.match(body, /^force_voice_chat=true$/m);
});

test("is a no-op without a managed mod or on vanilla", async () => {
  const noVoice = await writeModConfigFiles({
    dataDir: await tempDir(),
    env: { TYPE: "PAPER", MODRINTH_PROJECTS: "vantage:v1" },
  });
  assert.deepEqual(noVoice, []);

  const vanilla = await writeModConfigFiles({
    dataDir: await tempDir(),
    env: { TYPE: "VANILLA", MODRINTH_PROJECTS: "simple-voice-chat:v1" },
  });
  assert.deepEqual(vanilla, []);
});

test("materializes operator-authored config for a mod in the set", async () => {
  const dataDir = await tempDir();
  const written = await writeModConfigFiles({
    dataDir,
    env: { TYPE: "PAPER", MODRINTH_PROJECTS: "worldedit:v1" },
    modConfig: [
      {
        slug: "worldedit",
        path: "worldedit/config.properties",
        format: "properties",
        values: { "max-blocks-changed": "1000000" },
      },
    ],
  });
  const path = join(dataDir, "plugins", "worldedit", "config.properties");
  assert.deepEqual(written, [path]);
  assert.match(await readFile(path, "utf8"), /^max-blocks-changed=1000000$/m);
});

test("skips authored config for a mod not in the active set", async () => {
  const written = await writeModConfigFiles({
    dataDir: await tempDir(),
    env: { TYPE: "PAPER", MODRINTH_PROJECTS: "vantage:v1" },
    modConfig: [
      {
        slug: "worldedit",
        path: "worldedit/config.properties",
        format: "properties",
        values: { "max-blocks-changed": "1000000" },
      },
    ],
  });
  assert.deepEqual(written, []);
});

test("never writes outside the loader config base (traversal guard)", async () => {
  const dataDir = await tempDir();
  const written = await writeModConfigFiles({
    dataDir,
    env: { TYPE: "PAPER", MODRINTH_PROJECTS: "worldedit:v1" },
    // A path that escapes the base should be skipped defensively even if it
    // somehow bypassed loadout validation.
    modConfig: [
      {
        slug: "worldedit",
        path: "../../escape.properties",
        format: "properties",
        values: { a: "1" },
      },
    ],
  });
  assert.deepEqual(written, []);
  assert.equal(existsSync(join(dataDir, "escape.properties")), false);
});
