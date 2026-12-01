import test from "node:test";
import assert from "node:assert/strict";
import { render } from "ink-testing-library";
import { Done } from "./Done.js";
import { finishDeploy, initialOnboardingState } from "../../onboarding-model.js";
import type { Actions } from "./App.js";

const noOp: Actions = {
  advance: () => undefined,
  back: () => undefined,
  editField: () => undefined,
  selectMode: () => undefined,
  toggleAdvanced: () => undefined,
  toggleReveal: () => undefined,
  preflightRetry: () => undefined,
  deployRetry: () => undefined,
  cancel: () => undefined,
  finish: () => undefined,
};

test("done renders the one-time first-admin claim handoff", () => {
  const state = finishDeploy(
    initialOnboardingState({ dir: "/srv/beacon" }),
    true,
    {
      appUrl: "https://mc.example.test",
      adminUrl: "https://mc.example.test/admin",
      claimUrl: "https://mc.example.test/claim?token=first-admin-token",
    },
  );
  const { lastFrame } = render(<Done state={state} actions={noOp} />);
  const frame = lastFrame() ?? "";

  assert.match(frame, /Claim admin/);
  assert.match(frame, /https:\/\/mc\.example\.test\/claim\?token=first-admin-token/);
  assert.match(frame, /Open the one-time claim link/);
  assert.doesNotMatch(frame, /admin account you just created/);
});
