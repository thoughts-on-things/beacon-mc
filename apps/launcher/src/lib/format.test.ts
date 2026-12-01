import assert from "node:assert/strict";
import { test } from "node:test";

import { formatBytes } from "./format";

test("formatBytes: non-positive is 0 MB", () => {
  assert.equal(formatBytes(0), "0 MB");
  assert.equal(formatBytes(-1), "0 MB");
});

test("formatBytes: sub-10 MB keeps one decimal, larger rounds", () => {
  assert.equal(formatBytes(1.5 * 1024 * 1024), "1.5 MB");
  assert.equal(formatBytes(42 * 1024 * 1024), "42 MB");
});

test("formatBytes: 1024 MB and up switch to GB with one decimal", () => {
  assert.equal(formatBytes(1024 * 1024 * 1024), "1.0 GB");
  assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), "2.5 GB");
});
