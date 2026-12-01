import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseAtlasAuthFlow } from "./atlas-auth-flow";

describe("atlas auth flow", () => {
  it("accepts the public join flow", () => {
    assert.equal(parseAtlasAuthFlow("public-join"), "public-join");
  });

  it("falls back invalid flows to sign-in", () => {
    assert.equal(parseAtlasAuthFlow(null), "sign-in");
    assert.equal(parseAtlasAuthFlow("bad"), "sign-in");
  });
});

