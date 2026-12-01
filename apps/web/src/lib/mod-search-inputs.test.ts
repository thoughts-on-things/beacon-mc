import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseModFacetList,
  parseModIdOrSlug,
  parseModMcVersion,
  parseModSearchLimit,
  parseModSearchQuery,
} from "./mod-search-inputs";

test("parseModSearchLimit clamps to the RPC contract", () => {
  assert.equal(parseModSearchLimit(null), 20);
  assert.equal(parseModSearchLimit("0"), 1);
  assert.equal(parseModSearchLimit("-10"), 1);
  assert.equal(parseModSearchLimit("200"), 50);
  assert.equal(parseModSearchLimit("12.9"), 12);
  assert.equal(parseModSearchLimit("nope"), 20);
});

test("parseModSearchQuery distinguishes empty from oversize", () => {
  assert.equal(parseModSearchQuery("  "), "");
  assert.equal(parseModSearchQuery(" vantage "), "vantage");
  assert.equal(parseModSearchQuery("x".repeat(121)), null);
});

test("parseModIdOrSlug rejects values outside the RPC contract", () => {
  assert.equal(parseModIdOrSlug("vantage"), "vantage");
  assert.equal(parseModIdOrSlug(""), null);
  assert.equal(parseModIdOrSlug("x".repeat(121)), null);
});

test("parseModMcVersion accepts blank as unset and rejects oversize", () => {
  assert.equal(parseModMcVersion(null), undefined);
  assert.equal(parseModMcVersion("  "), undefined);
  assert.equal(parseModMcVersion("26.1.2"), "26.1.2");
  assert.equal(parseModMcVersion("x".repeat(41)), null);
});

test("parseModFacetList bounds item length and count", () => {
  const values = Array.from({ length: 25 }, (_, i) => `tag-${i}`);
  assert.equal(parseModFacetList(values.join(",")).length, 20);
  assert.deepEqual(parseModFacetList(`ok,${"x".repeat(65)},also-ok`), [
    "ok",
    "also-ok",
  ]);
});
