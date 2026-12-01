import assert from "node:assert/strict";
import { test } from "node:test";

import { labelLoader, serverGlyph, serverHost, serverTone } from "./server-visual";

test("labelLoader title-cases a loader id and passes through empty", () => {
  assert.equal(labelLoader("fabric"), "Fabric");
  assert.equal(labelLoader("quilt"), "Quilt");
  assert.equal(labelLoader(""), "");
});

test("serverHost strips the scheme, keeps a non-default port, tolerates junk", () => {
  assert.equal(serverHost("https://friends.beacon-mc.io"), "friends.beacon-mc.io");
  assert.equal(serverHost("https://friends.beacon-mc.io/i/lo_x"), "friends.beacon-mc.io");
  assert.equal(serverHost("http://localhost:3000"), "localhost:3000");
  // Not a URL → the raw string, so a card always shows something.
  assert.equal(serverHost("not a url"), "not a url");
});

test("serverGlyph takes the first alphanumeric char, uppercased", () => {
  assert.equal(serverGlyph("Hearthside"), "H");
  assert.equal(serverGlyph("driftholm"), "D");
  assert.equal(serverGlyph("  ~world"), "W");
  assert.equal(serverGlyph("123abc"), "1");
  assert.equal(serverGlyph(""), "B");
  assert.equal(serverGlyph("✨"), "B");
});

test("serverTone is deterministic and stable per key", () => {
  assert.deepEqual(serverTone("lo_a"), serverTone("lo_a"));
  assert.notDeepEqual(serverTone("lo_a"), serverTone("lo_b"));
  const [a, b] = serverTone("lo_a");
  assert.match(a, /^hsl\(/);
  assert.match(b, /^hsl\(/);
});
