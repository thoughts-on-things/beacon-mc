import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { LaunchPhase } from "@beacon/launch";

import { LAUNCH_STEPS, launchStepState, PHASE_STEP } from "./launch-steps.js";

describe("launch step mapping", () => {
  it("spawn keeps the last step active (spinner while the JVM starts)", () => {
    assert.equal(launchStepState("spawn", LAUNCH_STEPS.length - 1), "active");
  });

  it("done renders every step complete — no step stays active", () => {
    for (let i = 0; i < LAUNCH_STEPS.length; i += 1) {
      assert.equal(launchStepState("done", i), "done");
    }
  });

  it("every phase maps to a valid step or past-the-end (done)", () => {
    for (const [phase, step] of Object.entries(PHASE_STEP)) {
      assert.ok(
        step >= 0 && step <= LAUNCH_STEPS.length,
        `${phase} maps to ${step}`,
      );
    }
  });

  it("phases progress monotonically through the steps", () => {
    const order: LaunchPhase[] = [
      "resolve",
      "plan",
      "download",
      "verify",
      "java",
      "loader",
      "spawn",
      "done",
    ];
    for (let i = 1; i < order.length; i += 1) {
      assert.ok(PHASE_STEP[order[i]!] >= PHASE_STEP[order[i - 1]!]);
    }
  });
});
