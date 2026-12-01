import assert from "node:assert/strict";
import { test } from "node:test";

import { initialNavState, navReduce, parseLoadoutUri, type NavState } from "./nav";

test("parseLoadoutUri extracts the trailing loadout id", () => {
  assert.equal(parseLoadoutUri("beacon://play/lo_forgewright"), "lo_forgewright");
  assert.equal(parseLoadoutUri("beacon://forgewright/lo_8fa2c1"), "lo_8fa2c1");
  assert.equal(parseLoadoutUri("https://example.com/lo_x"), null);
  assert.equal(parseLoadoutUri("not a url"), null);
});

test("initial state defaults to the signed-in library", () => {
  const s = initialNavState();
  assert.equal(s.screen, "library");
  assert.equal(s.signedIn, true);
});

test("signed-out initial state lands on sign-in", () => {
  const s = initialNavState(false);
  assert.equal(s.screen, "signin");
  assert.equal(s.signedIn, false);
});

test("deep-link before sign-in parks the loadout + origin, then replays on sign-in", () => {
  let s = initialNavState(false);
  s = navReduce(s, {
    type: "deep-link",
    loadoutId: "lo_forgewright",
    beaconOrigin: "https://play.example",
  });
  assert.equal(s.screen, "signin");
  assert.equal(s.pendingLoadoutId, "lo_forgewright");
  assert.equal(s.pendingBeaconOrigin, "https://play.example");

  s = navReduce(s, { type: "signed-in" });
  assert.equal(s.screen, "confirm");
  assert.equal(s.activeLoadoutId, "lo_forgewright");
  assert.equal(s.activeBeaconOrigin, "https://play.example");
  assert.equal(s.pendingLoadoutId, null);
  assert.equal(s.pendingBeaconOrigin, null);
});

test("deep-link while signed in goes straight to confirm with its origin", () => {
  const s = navReduce(initialNavState(true), {
    type: "deep-link",
    loadoutId: "lo_driftholm",
    beaconOrigin: "https://driftholm.example",
  });
  assert.equal(s.screen, "confirm");
  assert.equal(s.activeLoadoutId, "lo_driftholm");
  assert.equal(s.activeBeaconOrigin, "https://driftholm.example");
});

test("a repeat deep-link for the launching server leaves the launch running", () => {
  const link = {
    type: "deep-link" as const,
    loadoutId: "lo_driftholm",
    beaconOrigin: "https://driftholm.example",
  };
  let s = navReduce(initialNavState(true), link);
  s = navReduce(s, { type: "confirm-install" });
  assert.equal(s.screen, "launching");
  assert.equal(navReduce(s, link), s);

  // A different server still interrupts to its own confirm screen.
  const other = navReduce(s, { ...link, loadoutId: "lo_other" });
  assert.equal(other.screen, "confirm");
  assert.equal(other.activeLoadoutId, "lo_other");
});

test("in-app play carries the server's beacon origin (real launch target)", () => {
  const s = navReduce(initialNavState(true), {
    type: "play",
    loadoutId: "lo_driftholm",
    beaconOrigin: "https://driftholm.example",
    installed: false,
  });
  assert.equal(s.screen, "confirm");
  assert.equal(s.activeLoadoutId, "lo_driftholm");
  assert.equal(s.activeBeaconOrigin, "https://driftholm.example");
});

test("play routes by install state", () => {
  const base = initialNavState(true);
  assert.equal(
    navReduce(base, {
      type: "play",
      loadoutId: "lo_driftholm",
      beaconOrigin: "https://driftholm.example",
      installed: true,
    }).screen,
    "launching",
  );
  assert.equal(
    navReduce(base, {
      type: "play",
      loadoutId: "lo_x",
      beaconOrigin: "https://x.example",
      installed: false,
    }).screen,
    "confirm",
  );
});

test("confirm → install goes straight to launching (engine-driven)", () => {
  let s: NavState = navReduce(initialNavState(true), {
    type: "deep-link",
    loadoutId: "lo_forgewright",
    beaconOrigin: "https://play.example",
  });
  assert.equal(s.screen, "confirm");
  s = navReduce(s, { type: "confirm-install" });
  assert.equal(s.screen, "launching");
  assert.equal(s.activeBeaconOrigin, "https://play.example");
  s = navReduce(s, { type: "back-to-library" });
  assert.equal(s.screen, "library");
});

test("sidebar destinations switch screens", () => {
  const base = initialNavState(true);
  assert.equal(navReduce(base, { type: "open-browse" }).screen, "browse");
  assert.equal(navReduce(base, { type: "open-settings" }).screen, "settings");
});

test("open-server pushes the detail screen with the server as the active target", () => {
  const s = navReduce(initialNavState(true), {
    type: "open-server",
    loadoutId: "lo_friends",
    beaconOrigin: "https://friends.beacon-mc.io",
  });
  assert.equal(s.screen, "server");
  assert.equal(s.activeLoadoutId, "lo_friends");
  assert.equal(s.activeBeaconOrigin, "https://friends.beacon-mc.io");
  // Play from the detail launches this target directly.
  assert.equal(navReduce(s, { type: "back-to-library" }).screen, "library");
});

test("sign-out clears active + pending and returns to sign-in", () => {
  let s = navReduce(initialNavState(true), {
    type: "play",
    loadoutId: "lo_driftholm",
    beaconOrigin: "https://driftholm.example",
    installed: true,
  });
  s = navReduce(s, { type: "sign-out" });
  assert.equal(s.screen, "signin");
  assert.equal(s.signedIn, false);
  assert.equal(s.activeLoadoutId, null);
  assert.equal(s.activeBeaconOrigin, null);
  assert.equal(s.pendingBeaconOrigin, null);
});

test("session-expired parks the active loadout for replay after re-sign-in", () => {
  let s: NavState = navReduce(initialNavState(true), {
    type: "deep-link",
    loadoutId: "lo_forgewright",
    beaconOrigin: "https://play.example",
  });
  assert.equal(s.screen, "confirm");

  s = navReduce(s, { type: "session-expired" });
  assert.equal(s.screen, "signin");
  assert.equal(s.signedIn, false);
  assert.equal(s.activeLoadoutId, null);
  assert.equal(s.pendingLoadoutId, "lo_forgewright");
  assert.equal(s.pendingBeaconOrigin, "https://play.example");

  // Re-sign-in replays the parked target straight to confirm.
  s = navReduce(s, { type: "signed-in" });
  assert.equal(s.screen, "confirm");
  assert.equal(s.activeLoadoutId, "lo_forgewright");
  assert.equal(s.activeBeaconOrigin, "https://play.example");
});
