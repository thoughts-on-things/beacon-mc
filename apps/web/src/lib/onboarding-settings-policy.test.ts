import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_ONBOARDING_SETTINGS,
  checklistToText,
  normalizeOnboardingSettings,
  parseChecklistText,
  parseOnboardingSettingsForm,
} from "./onboarding-settings-policy";

describe("onboarding settings policy", () => {
  it("loads defaults for missing or malformed saved values", () => {
    assert.deepEqual(normalizeOnboardingSettings(null), DEFAULT_ONBOARDING_SETTINGS);
    assert.equal(
      normalizeOnboardingSettings({ serverName: "  The Realm  " }).serverName,
      "The Realm",
    );
    assert.equal(
      normalizeOnboardingSettings({ previewStyle: "bad" }).previewStyle,
      DEFAULT_ONBOARDING_SETTINGS.previewStyle,
    );
  });

  it("respects an explicit previewEnabled toggle", () => {
    assert.equal(
      normalizeOnboardingSettings({ previewEnabled: false }).previewEnabled,
      false,
    );
    assert.equal(
      normalizeOnboardingSettings({ previewEnabled: true }).previewEnabled,
      true,
    );
    assert.equal(
      normalizeOnboardingSettings({}).previewEnabled,
      DEFAULT_ONBOARDING_SETTINGS.previewEnabled,
    );
  });

  it("parses checklist text into bounded checklist items", () => {
    assert.deepEqual(parseChecklistText("Rules: Be kind\nInstall: Use Paper 1.21"), [
      { title: "Rules", body: "Be kind" },
      { title: "Install", body: "Use Paper 1.21" },
    ]);
    assert.deepEqual(parseChecklistText("Bring snacks"), [
      { title: "Step 1", body: "Bring snacks" },
    ]);
    assert.equal(checklistToText([]), "");
  });

  it("parses admin form data into saveable settings", () => {
    const formData = new FormData();
    formData.set("serverName", "Weekend Realm");
    formData.set("serverDescription", "Small survival server.");
    formData.set("joinEyebrow", "Invite only");
    formData.set("joinTitle", "Join Weekend Realm");
    formData.set("joinCopy", "Claim your username and wait for approval.");
    formData.set("previewEnabled", "on");
    formData.set("previewStyle", "forest");
    formData.set("previewTitle", "Spawn is visible after approval");
    formData.set("previewCopy", "The public preview is intentionally limited.");
    formData.set("checklistText", "Rules: No griefing\nInstall: Vanilla launcher works");

    assert.deepEqual(parseOnboardingSettingsForm(formData), {
      serverName: "Weekend Realm",
      serverDescription: "Small survival server.",
      joinEyebrow: "Invite only",
      joinTitle: "Join Weekend Realm",
      joinCopy: "Claim your username and wait for approval.",
      previewEnabled: true,
      previewStyle: "forest",
      previewTitle: "Spawn is visible after approval",
      previewCopy: "The public preview is intentionally limited.",
      checklist: [
        { title: "Rules", body: "No griefing" },
        { title: "Install", body: "Vanilla launcher works" },
      ],
    });
  });
});
