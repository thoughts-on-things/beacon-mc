import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BEDROCK_CROSSPLAY_ENV_KEY,
  FLOODGATE_PLUGIN_URL,
  GEYSER_PLUGIN_URL,
} from "@beacon/shared/bedrock-crossplay";

import { applyBedrockCrossplayEnv as applyEnv } from "./bedrock-container-env.js";

const quiet = () => {};
const VIA = "https://github.com/ViaVersion/ViaVersion/releases/download/5.13.2/ViaVersion-5.13.2.jar";
const applyBedrockCrossplayEnv = (
  env: string[],
  log: Parameters<typeof applyEnv>[1],
  via = async () => VIA,
) => applyEnv(env, log, via);

function plugins(env: string[]): string | undefined {
  return env.find((e) => e.startsWith("PLUGINS="))?.slice("PLUGINS=".length);
}

test("leaves the env alone when crossplay is off", async () => {
  const env = ["TYPE=PAPER", "PLUGINS=https://example.com/a.jar"];
  assert.deepEqual(await applyBedrockCrossplayEnv(env, quiet), env);
});

test("adds Geyser, Floodgate and ViaVersion to PLUGINS on Paper", async () => {
  const out = await applyBedrockCrossplayEnv(
    ["TYPE=PAPER", `${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`],
    quiet,
  );
  assert.equal(plugins(out), `${GEYSER_PLUGIN_URL},${FLOODGATE_PLUGIN_URL},${VIA}`);
  // The pseudo-key survives here; the payload builder strips it later.
  assert.ok(out.includes(`${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`));
});

test("appends after CurseForge plugin URLs without duplicating", async () => {
  const out = await applyBedrockCrossplayEnv(
    [
      "TYPE=PURPUR",
      `${BEDROCK_CROSSPLAY_ENV_KEY}=true`,
      `PLUGINS=https://edge.forgecdn.net/x.jar,${GEYSER_PLUGIN_URL}`,
    ],
    quiet,
  );
  assert.equal(
    plugins(out),
    `https://edge.forgecdn.net/x.jar,${GEYSER_PLUGIN_URL},${FLOODGATE_PLUGIN_URL},${VIA}`,
  );
  assert.equal(out.filter((e) => e.startsWith("PLUGINS=")).length, 1);
});

test("skips with a warning on a loader that can't run Geyser", async () => {
  const logs: string[] = [];
  const env = ["TYPE=FABRIC", `${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`];
  const out = await applyBedrockCrossplayEnv(env, (level, msg) => logs.push(`${level}:${msg}`));
  assert.equal(plugins(out), undefined);
  assert.ok(logs.some((l) => l.startsWith("warn:")));
});

test("turns signed-chat enforcement off while crossplay is on", async () => {
  const out = await applyBedrockCrossplayEnv(
    ["TYPE=PAPER", "ENFORCE_SECURE_PROFILE=TRUE", `${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`],
    quiet,
  );
  assert.deepEqual(
    out.filter((e) => e.startsWith("ENFORCE_SECURE_PROFILE=")),
    ["ENFORCE_SECURE_PROFILE=FALSE"],
  );
  // Also when the key was never set (Minecraft's default is on).
  const bare = await applyBedrockCrossplayEnv(["TYPE=PAPER", `${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`], quiet);
  assert.ok(bare.includes("ENFORCE_SECURE_PROFILE=FALSE"));
});

test("skips on a Minecraft version older than Geyser supports", async () => {
  const logs: string[] = [];
  const env = ["TYPE=PAPER", "VERSION=1.21.4", `${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`];
  const out = await applyBedrockCrossplayEnv(env, (level, msg) => logs.push(`${level}:${msg}`));
  assert.deepEqual(out, env);
  assert.ok(logs.some((l) => l.startsWith("warn:") && /26\.3/.test(l)));
});

test("keeps the operator's own ViaVersion instead of adding a second", async () => {
  for (const entry of ["MODRINTH_PROJECTS=chunky,viaversion", "PLUGINS=/data/.beacon/ViaVersion-5.9.1.jar"]) {
    const out = await applyBedrockCrossplayEnv(
      ["TYPE=PAPER", entry, `${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`],
      quiet,
    );
    assert.ok(!plugins(out)?.includes(VIA), entry);
    assert.ok(plugins(out)?.includes(GEYSER_PLUGIN_URL), entry);
  }
});

test("still applies when ViaVersion can't be looked up", async () => {
  const logs: string[] = [];
  const out = await applyBedrockCrossplayEnv(
    ["TYPE=PAPER", `${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`],
    (level, msg) => logs.push(`${level}:${msg}`),
    async () => {
      throw new Error("GitHub is down");
    },
  );
  assert.equal(plugins(out), `${GEYSER_PLUGIN_URL},${FLOODGATE_PLUGIN_URL}`);
  assert.ok(logs.some((l) => l.startsWith("warn:") && /GitHub is down/.test(l)));
});
