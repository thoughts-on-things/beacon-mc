import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BEDROCK_CROSSPLAY_ENV_KEY,
  FLOODGATE_PLUGIN_URL,
  GEYSER_PLUGIN_URL,
} from "@beacon/shared/bedrock-crossplay";

import { applyBedrockCrossplayEnv } from "./bedrock-container-env.js";

const quiet = () => {};

function plugins(env: string[]): string | undefined {
  return env.find((e) => e.startsWith("PLUGINS="))?.slice("PLUGINS=".length);
}

test("leaves the env alone when crossplay is off", () => {
  const env = ["TYPE=PAPER", "PLUGINS=https://example.com/a.jar"];
  assert.deepEqual(applyBedrockCrossplayEnv(env, quiet), env);
});

test("adds Geyser and Floodgate to PLUGINS on Paper", () => {
  const out = applyBedrockCrossplayEnv(
    ["TYPE=PAPER", `${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`],
    quiet,
  );
  assert.equal(plugins(out), `${GEYSER_PLUGIN_URL},${FLOODGATE_PLUGIN_URL}`);
  // The pseudo-key survives here; the payload builder strips it later.
  assert.ok(out.includes(`${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`));
});

test("appends after CurseForge plugin URLs without duplicating", () => {
  const out = applyBedrockCrossplayEnv(
    [
      "TYPE=PURPUR",
      `${BEDROCK_CROSSPLAY_ENV_KEY}=true`,
      `PLUGINS=https://edge.forgecdn.net/x.jar,${GEYSER_PLUGIN_URL}`,
    ],
    quiet,
  );
  assert.equal(
    plugins(out),
    `https://edge.forgecdn.net/x.jar,${GEYSER_PLUGIN_URL},${FLOODGATE_PLUGIN_URL}`,
  );
  assert.equal(out.filter((e) => e.startsWith("PLUGINS=")).length, 1);
});

test("skips with a warning on a loader that can't run Geyser", () => {
  const logs: string[] = [];
  const env = ["TYPE=FABRIC", `${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`];
  const out = applyBedrockCrossplayEnv(env, (level, msg) => logs.push(`${level}:${msg}`));
  assert.equal(plugins(out), undefined);
  assert.ok(logs.some((l) => l.startsWith("warn:")));
});

test("turns signed-chat enforcement off while crossplay is on", () => {
  const out = applyBedrockCrossplayEnv(
    ["TYPE=PAPER", "ENFORCE_SECURE_PROFILE=TRUE", `${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`],
    quiet,
  );
  assert.deepEqual(
    out.filter((e) => e.startsWith("ENFORCE_SECURE_PROFILE=")),
    ["ENFORCE_SECURE_PROFILE=FALSE"],
  );
  // Also when the key was never set (Minecraft's default is on).
  const bare = applyBedrockCrossplayEnv(["TYPE=PAPER", `${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`], quiet);
  assert.ok(bare.includes("ENFORCE_SECURE_PROFILE=FALSE"));
});

test("skips on a Minecraft version older than Geyser supports", () => {
  const logs: string[] = [];
  const env = ["TYPE=PAPER", "VERSION=1.21.4", `${BEDROCK_CROSSPLAY_ENV_KEY}=TRUE`];
  const out = applyBedrockCrossplayEnv(env, (level, msg) => logs.push(`${level}:${msg}`));
  assert.deepEqual(out, env);
  assert.ok(logs.some((l) => l.startsWith("warn:") && /26\.3/.test(l)));
});
