import test from "node:test";
import assert from "node:assert/strict";
import { render } from "ink-testing-library";
import { Mode } from "./Mode.js";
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

test("mode shows every ingress card", () => {
  const state = initialOnboardingState({ dir: "/tmp/x" });
  const { lastFrame } = render(<Mode state={state} actions={noOp} />);
  const frame = lastFrame() ?? "";
  assert.match(frame, /Tailscale/);
  assert.match(frame, /Custom domain/);
  assert.match(frame, /Local/);
});

test("Enter on the initially-focused (tailscale) card selects it", () => {
  let picked: string | null = null;
  const actions: Actions = {
    ...noOp,
    selectMode: (mode) => {
      picked = mode;
    },
  };
  const state = initialOnboardingState({ dir: "/tmp/x" });
  const { stdin } = render(<Mode state={state} actions={actions} />);
  // Focus starts on the first card (tailscale) — Enter picks it without Tab.
  // Regression for the Rezi-era bug where Enter on mode "did nothing".
  stdin.write("\r");
  assert.equal(picked, "tailscale");
});
