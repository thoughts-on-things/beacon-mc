import assert from "node:assert/strict";
import { test } from "node:test";

import { errorMessage } from "./errors";

test("errorMessage keeps Error messages", () => {
  assert.equal(errorMessage(new Error("GET x responded 503"), "fallback"), "GET x responded 503");
});

test("errorMessage keeps the string a Tauri command rejects with", () => {
  assert.equal(
    errorMessage("No Java 25 found on this system.", "The launch failed."),
    "No Java 25 found on this system.",
  );
});

test("errorMessage falls back for empty or unknown rejections", () => {
  assert.equal(errorMessage("", "fallback"), "fallback");
  assert.equal(errorMessage(new Error(""), "fallback"), "fallback");
  assert.equal(errorMessage({ code: 1 }, "fallback"), "fallback");
  assert.equal(errorMessage(undefined, "fallback"), "fallback");
});
