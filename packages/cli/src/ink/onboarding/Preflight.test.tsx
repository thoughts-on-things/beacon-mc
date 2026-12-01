import test from "node:test";
import assert from "node:assert/strict";
import { render } from "ink-testing-library";
import { Preflight } from "./Preflight.js";
import { initialOnboardingState } from "../../onboarding-model.js";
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

test("preflight renders the project directory and the three checks", () => {
  const state = initialOnboardingState({ dir: "/tmp/x" });
  const { lastFrame } = render(<Preflight state={state} actions={noOp} />);
  const frame = lastFrame() ?? "";
  assert.match(frame, /Let's get your beacon online/);
  assert.match(frame, /\/tmp\/x/);
  assert.match(frame, /Docker CLI/);
  assert.match(frame, /Docker daemon/);
  assert.match(frame, /Docker Compose v2/);
  assert.match(frame, /Continue/);
});

test("preflight Enter activates the focused Continue button (no Tab needed)", () => {
  let advanced = 0;
  const actions: Actions = { ...noOp, advance: () => (advanced += 1) };
  const state = initialOnboardingState({ dir: "/tmp/x" });
  const { stdin } = render(<Preflight state={state} actions={actions} />);
  stdin.write("\r");
  assert.equal(advanced, 1, "Enter without Tab should activate the focused primary button");
});

test("preflight 'r' shortcut triggers a re-check", () => {
  let recheck = 0;
  const actions: Actions = { ...noOp, preflightRetry: () => (recheck += 1) };
  const state = initialOnboardingState({ dir: "/tmp/x" });
  const { stdin } = render(<Preflight state={state} actions={actions} />);
  stdin.write("r");
  assert.equal(recheck, 1);
});
