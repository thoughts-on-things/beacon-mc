import assert from "node:assert/strict";
import test from "node:test";
import { actionForChoice, actionsForTab, tuiActions, visibleTuiActions, visibleTuiTabs } from "./tui-model.js";

test("TUI actions cover host ops only", () => {
  const actions = visibleTuiActions();

  assert.equal(actions[0]?.value, "doctor");
  assert.equal(actions[0]?.label, "Check host");
  assert.equal(actionForChoice("up")?.command, "beacon up");
  assert.equal(actionForChoice("upgrade")?.command, "beacon upgrade latest --yes");
  assert.equal(actionForChoice("down")?.command, "beacon down");
  assert.equal(actionForChoice("admin")?.command, "beacon admin");
});

test("TUI no longer exposes admin-rpc or atlas commands", () => {
  for (const removed of ["create", "operations", "snapshots", "backups", "directory", "players", "atlas-up", "atlas-status"]) {
    assert.equal(
      actionForChoice(removed as never),
      undefined,
      `expected ${removed} to be cut from the slim CLI`,
    );
  }
});

test("every action declares a run kind and an icon", () => {
  for (const action of tuiActions) {
    assert.ok(["panel", "handoff", "browser", "in-app"].includes(action.runKind), `${action.value} runKind`);
    assert.ok(action.icon.length > 0, `${action.value} icon`);
  }
  assert.equal(actionForChoice("status")?.runKind, "panel");
  assert.equal(actionForChoice("up")?.runKind, "handoff");
  assert.equal(actionForChoice("open")?.runKind, "browser");
  assert.equal(actionForChoice("logs")?.runKind, "in-app");
  // Restart runs in the in-app output panel (captured, no terminal handoff) so
  // it can't leave the TUI's alternate screen in a broken state.
  assert.equal(actionForChoice("restart")?.runKind, "panel");
});

test("actionsForTab groups actions by category without the system entry", () => {
  const deploy = actionsForTab("deploy");
  assert.ok(deploy.length > 0);
  assert.ok(deploy.every((action) => action.category === "deploy"));
  assert.equal(actionsForTab("deploy").some((action) => action.value === "quit"), false);
});

test("dashboard tabs cover deploy and observe", () => {
  const tabs = visibleTuiTabs().map((tab) => tab.id);
  assert.deepEqual(tabs, ["deploy", "observe"]);
});
