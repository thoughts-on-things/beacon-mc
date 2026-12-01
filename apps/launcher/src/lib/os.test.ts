import { test } from "node:test";
import assert from "node:assert/strict";

import { osClass } from "./os";

test("osClass detects macOS from the WKWebView user agent", () => {
  assert.equal(
    osClass(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
    ),
    "mac",
  );
});

test("osClass uses the Fluent chrome on Windows", () => {
  assert.equal(
    osClass("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/120.0"),
    "win",
  );
});

test("osClass uses the GNOME chrome on Linux (WebKitGTK)", () => {
  assert.equal(
    osClass("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)"),
    "gnome",
  );
});

test("osClass falls back to the Fluent chrome for an unknown agent", () => {
  assert.equal(osClass(""), "win");
});
