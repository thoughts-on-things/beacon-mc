import test from "node:test";
import assert from "node:assert/strict";
import {
  advance,
  appendTaskLine,
  defaultDeployTasks,
  defaultPreflightChecks,
  editField,
  essentialFields,
  finishDeploy,
  goBack,
  initialOnboardingState,
  preflightPassed,
  preflightRunning,
  resetPreflight,
  retryDeploy,
  setCheckStatus,
  setConflicts,
  setMode,
  setTaskStatus,
  toggleAdvanced,
} from "./onboarding-model.js";

const baseDraft = {
  dir: "/tmp/beacon",
  appUrl: "https://mc.example.test",
  adminUsername: "luis",
  mcImage: "itzg/minecraft-server:java25",
  mcVersion: "26.1.2",
  tailscaleAuthKey: "tskey-auth-test",
};

test("initial state begins on the preflight phase", () => {
  const state = initialOnboardingState();
  assert.equal(state.phase, "preflight");
  assert.equal(state.preflightChecks.length, defaultPreflightChecks().length);
  assert.equal(preflightPassed(state), false);
  assert.equal(preflightRunning(state), true);
});

test("preflight does not advance until every check passes", () => {
  let state = { ...initialOnboardingState(), phase: "preflight" as const };
  const blocked = advance(state);
  assert.equal(blocked.kind, "blocked");
  assert.equal(blocked.state.phase, "preflight");

  // Mark every check ok.
  for (const id of ["docker-cli", "docker-daemon", "docker-compose", "writable-dir"] as const) {
    state = setCheckStatus(state, id, "ok", "fine");
  }
  const moved = advance(state);
  assert.equal(moved.kind, "moved");
  assert.equal(moved.state.phase, "mode");
});

test("resetPreflight bumps the attempt counter and clears statuses", () => {
  let state = { ...initialOnboardingState(), phase: "preflight" as const };
  state = setCheckStatus(state, "docker-cli", "fail", "not installed");
  const reset = resetPreflight(state);
  assert.equal(reset.preflightAttempt, state.preflightAttempt + 1);
  assert.equal(reset.preflightChecks.every((c) => c.status === "pending"), true);
});

test("essentials phase blocks with missing required fields", () => {
  const base = initialOnboardingState();
  // appUrl default is invalid (.ts.net example) — fine; we'll just clear the admin to force an error.
  const state = {
    ...base,
    phase: "essentials" as const,
    draft: { ...base.draft, adminUsername: "" },
  };
  const result = advance(state);
  assert.equal(result.kind, "blocked");
  assert.ok(result.state.errors.adminUsername);
});

test("essentials include required Minecraft versioning fields", () => {
  const fields = essentialFields(initialOnboardingState().draft);
  assert.ok(fields.includes("mcImage"));
  assert.ok(fields.includes("mcVersion"));
  // Microsoft credentials are gone — Atlas brokers login and the CLI registers
  // the Beacon automatically, so they're not onboarding fields anymore.
  assert.ok(!fields.includes("microsoftClientId" as never));
});

test("essentials phase advances once required fields validate", () => {
  const base = initialOnboardingState({ ...baseDraft });
  const state = { ...base, phase: "essentials" as const };
  const result = advance(state);
  assert.equal(result.kind, "moved");
  assert.equal(result.state.phase, "review");
});

test("mode switch hides Tailscale fields in custom mode", () => {
  const base = initialOnboardingState();
  const tailscaleFields = essentialFields(base.draft);
  assert.ok(tailscaleFields.includes("tailscaleAuthKey"));

  const customState = setMode(base, "custom");
  const customFields = essentialFields(customState.draft);
  assert.equal(customFields.includes("tailscaleAuthKey"), false);
  assert.equal(customFields.includes("tailscaleHostname"), false);
});

test("toggleAdvanced flips the show flag", () => {
  const state = initialOnboardingState();
  assert.equal(state.showAdvanced, false);
  assert.equal(toggleAdvanced(state).showAdvanced, true);
});

test("editField updates draft and clears its error", () => {
  const state = {
    ...initialOnboardingState(),
    errors: { adminUsername: "Required" } as const,
  };
  const next = editField(state, "adminUsername", "luis");
  assert.equal(next.draft.adminUsername, "luis");
  assert.equal(next.errors.adminUsername, undefined);
});

test("goBack from preflight is a no-op (it's the entry phase)", () => {
  const state = initialOnboardingState();
  assert.equal(state.phase, "preflight");
  assert.equal(goBack(state).phase, "preflight");
});

test("goBack from failed returns to review and clears failure", () => {
  const state = {
    ...initialOnboardingState(),
    phase: "failed" as const,
    failure: "boom",
  };
  const next = goBack(state);
  assert.equal(next.phase, "review");
  assert.equal(next.failure, null);
});

test("default deploy tasks register with Atlas after scaffold, before pull", () => {
  const ids = defaultDeployTasks().map((t) => t.id);
  assert.deepEqual(ids, ["scaffold", "register", "pull", "up", "ingress", "health"]);
  assert.equal(ids.indexOf("register"), 1);
  assert.ok(ids.indexOf("register") < ids.indexOf("pull"));

  const register = defaultDeployTasks().find((t) => t.id === "register");
  assert.equal(register?.label, "Register with Atlas");
  assert.equal(register?.status, "pending");
});

test("setTaskStatus and appendTaskLine track deploy progress", () => {
  let state = initialOnboardingState();
  state = setTaskStatus(state, "pull", "running", "downloading");
  assert.equal(state.deployTasks.find((t) => t.id === "pull")?.status, "running");

  state = appendTaskLine(state, "pull", "Pulling minecraft");
  state = appendTaskLine(state, "pull", "Pulling web");
  const task = state.deployTasks.find((t) => t.id === "pull");
  assert.deepEqual(task?.lines, ["Pulling minecraft", "Pulling web"]);
  assert.deepEqual(state.deployLogs, ["Pulling minecraft", "Pulling web"]);
});

test("finishDeploy → done on success, failed on failure", () => {
  const state = initialOnboardingState();
  const success = finishDeploy(state, true, { appUrl: "https://x", adminUrl: "https://x/admin", claimUrl: "https://x/claim?token=test" });
  assert.equal(success.phase, "done");

  const failure = finishDeploy(state, false, { appUrl: "https://x", adminUrl: "", claimUrl: null }, "pull failed");
  assert.equal(failure.phase, "failed");
  assert.equal(failure.failure, "pull failed");
});

test("review blocks deploy when the dir already has scaffold files", () => {
  let state = initialOnboardingState({ ...baseDraft });
  state = { ...state, phase: "review" };
  state = setConflicts(state, ["docker-compose.yml", ".env"]);
  const result = advance(state);
  assert.equal(result.kind, "blocked");
  assert.equal(result.state.phase, "review");
  assert.match(result.state.message, /already has Beacon files/);
});

test("review advances once conflicts are cleared", () => {
  let state = initialOnboardingState({ ...baseDraft });
  state = { ...state, phase: "review" };
  state = setConflicts(state, ["docker-compose.yml"]);
  state = setConflicts(state, []);
  const result = advance(state);
  assert.equal(result.kind, "moved");
  assert.equal(result.state.phase, "deploying");
});

test("retryDeploy resets tasks and bumps deployAttempt", () => {
  let state = initialOnboardingState();
  state = setTaskStatus(state, "pull", "fail", "boom");
  state = { ...state, phase: "failed", failure: "boom" };
  const retried = retryDeploy(state);
  assert.equal(retried.phase, "deploying");
  assert.equal(retried.deployAttempt, state.deployAttempt + 1);
  assert.equal(retried.deployTasks.every((t) => t.status === "pending"), true);
});
