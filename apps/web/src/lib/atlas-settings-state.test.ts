import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BeaconProfile } from "@thoughts-on-things/beacon-protocol/management";
import {
  atlasListedState,
  atlasProfileState,
} from "./atlas-settings-state";

const baseProfile: BeaconProfile = {
  name: "Old Realm",
  description: "Old description",
  mcAddress: "old.example.com",
  publicUrl: null,
  iconUrl: null,
  serverLocation: { region: "na" },
  communityLocation: { region: "na" },
  language: "en",
  joinPolicy: "gated",
  tags: ["old"],
  modpack: null,
  profileEnabled: true,
  hostName: null,
  vibe: null,
  difficulty: null,
  discordUrl: null,
  rules: [],
  noteBody: null,
  events: [],
  privacy: {
    coords: "public",
    roster: "public",
    activity: "public",
    mods: "public",
    perf: "public",
  },
  consentRoster: false,
  consentActivity: false,
};

describe("atlas settings state", () => {
  it("uses the saved Atlas listing value over stale initial props", () => {
    assert.equal(
      atlasListedState(false, {
        ok: true,
        savedAt: 1,
        atlas: { listed: true },
      }),
      true,
    );
  });

  it("keeps the initial listing value after a failed save", () => {
    assert.equal(
      atlasListedState(false, {
        ok: false,
        savedAt: 1,
        error: "nope",
        atlas: { listed: true },
      }),
      false,
    );
  });

  it("uses the saved Atlas profile over stale initial props", () => {
    const savedProfile = {
      ...baseProfile,
      name: "New Realm",
      joinPolicy: "open" as const,
    };

    assert.equal(
      atlasProfileState(baseProfile, {
        ok: true,
        savedAt: 1,
        atlas: { profile: savedProfile },
      }).name,
      "New Realm",
    );
    assert.equal(
      atlasProfileState(baseProfile, {
        ok: true,
        savedAt: 1,
        atlas: { profile: savedProfile },
      }).joinPolicy,
      "open",
    );
  });
});
