import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BEDROCK_CROSSPLAY_ENV_KEY,
  bedrockCrossplayBlocker,
  isBedrockCrossplayEnabled,
} from "./bedrock-crossplay.js";
import { classifyEnvKey } from "./server-env-spec.js";
import { isBeaconInternalEnvKey } from "./java-runtime.js";

test("only Paper and Purpur support crossplay", () => {
  assert.equal(bedrockCrossplayBlocker({ TYPE: "PAPER" }), null);
  assert.equal(bedrockCrossplayBlocker({ TYPE: "PURPUR" }), null);
  for (const type of ["VANILLA", "FOLIA", "FABRIC", "QUILT", "FORGE", "NEOFORGE"]) {
    assert.match(bedrockCrossplayBlocker({ TYPE: type }) ?? "", /Paper or Purpur/, type);
  }
});

test("isBedrockCrossplayEnabled reads the pseudo-key case-insensitively", () => {
  assert.equal(isBedrockCrossplayEnabled({ [BEDROCK_CROSSPLAY_ENV_KEY]: "TRUE" }), true);
  assert.equal(isBedrockCrossplayEnabled({ [BEDROCK_CROSSPLAY_ENV_KEY]: " true " }), true);
  assert.equal(isBedrockCrossplayEnabled({ [BEDROCK_CROSSPLAY_ENV_KEY]: "FALSE" }), false);
  assert.equal(isBedrockCrossplayEnabled({}), false);
  assert.equal(isBedrockCrossplayEnabled(null), false);
});

test("the toggle is loadout state that never reaches the container env", () => {
  assert.equal(classifyEnvKey(BEDROCK_CROSSPLAY_ENV_KEY), "loadout");
  assert.equal(isBeaconInternalEnvKey(BEDROCK_CROSSPLAY_ENV_KEY), true);
});

test("bedrockCrossplayBlocker checks the loader and Geyser's minimum version", () => {
  assert.equal(bedrockCrossplayBlocker({ TYPE: "PAPER", VERSION: "26.3" }), null);
  assert.equal(bedrockCrossplayBlocker({ TYPE: "PURPUR", VERSION: "26.3.1" }), null);
  assert.equal(bedrockCrossplayBlocker({ TYPE: "PAPER", VERSION: "LATEST" }), null);
  assert.equal(bedrockCrossplayBlocker({ TYPE: "PAPER" }), null);
  assert.match(bedrockCrossplayBlocker({ TYPE: "PAPER", VERSION: "1.21.4" }) ?? "", /26\.3 or newer/);
  assert.match(bedrockCrossplayBlocker({ TYPE: "FABRIC", VERSION: "26.3" }) ?? "", /Paper or Purpur/);
});
