import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { operationKindLabel, operationPhaseLabel } from "./operation-labels";

describe("operation labels", () => {
  it("maps known operation kinds to friendly labels", () => {
    assert.equal(operationKindLabel("lifecycle.recreate"), "Updating server");
    assert.equal(operationKindLabel("mods.apply"), "Applying mods");
    assert.equal(operationKindLabel("snapshot.restore"), "Restoring backup");
  });

  it("falls back to a generic label for unknown kinds", () => {
    assert.equal(operationKindLabel("something.new"), "Server update");
    assert.equal(operationKindLabel(""), "Server update");
  });

  it("maps known phases to friendly labels", () => {
    assert.equal(operationPhaseLabel("waiting-healthcheck"), "Booting");
    assert.equal(operationPhaseLabel("verifying-server"), "Verifying connection");
    assert.equal(operationPhaseLabel("backup"), "Backing up world");
  });

  it("still labels phases recorded under their old names", () => {
    assert.equal(operationPhaseLabel("verifying-rcon"), "Verifying connection");
  });

  it("returns null for missing or unknown phases", () => {
    assert.equal(operationPhaseLabel(null), null);
    assert.equal(operationPhaseLabel("nonexistent-phase"), null);
  });
});
