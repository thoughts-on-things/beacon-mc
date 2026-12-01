import test from "node:test";
import assert from "node:assert/strict";
import { matchingSuggestions } from "./Essentials.js";
import { setupFields } from "../../setup-model.js";

test("Minecraft runtime suggestions search versions and paired image tags", () => {
  const versionMatches = matchingSuggestions("26", setupFields.mcVersion.suggestions ?? []);
  assert.equal(versionMatches[0]?.value, "26.3");
  assert.equal(versionMatches[0]?.detail, "itzg/minecraft-server:java25");

  const imageMatches = matchingSuggestions("java21", setupFields.mcImage.suggestions ?? []);
  assert.equal(imageMatches[0]?.value, "itzg/minecraft-server:java21");
  assert.equal(imageMatches[0]?.detail, "MC_VERSION 1.21.11");
});
