import { test } from "node:test";
import assert from "node:assert/strict";

import {
  isSafeModConfigPath,
  mergeProperties,
  modConfigEqual,
  sanitizeLoadoutModConfig,
  type LoadoutModConfig,
} from "./mod-config.js";

test("mergeProperties writes managed keys under a banner on a fresh file", () => {
  const body = mergeProperties(null, { port: "24454", bind_address: "*" });
  assert.match(body, /^# Managed by Beacon/m);
  assert.match(body, /^port=24454$/m);
  assert.match(body, /^bind_address=\*$/m);
  assert.ok(body.endsWith("\n"));
});

test("mergeProperties reconciles a managed key in place, keeping the rest", () => {
  const existing = [
    "port=11111",
    "max_voice_distance=48",
    "# operator note",
    "enable_groups=true",
    "",
  ].join("\n");
  const body = mergeProperties(existing, { port: "24454" });
  // Beacon's key is replaced in place — not duplicated, not appended.
  assert.match(body, /^port=24454$/m);
  assert.doesNotMatch(body, /^port=11111$/m);
  assert.equal(body.match(/^port=/gm)?.length, 1);
  // The operator's other keys + comments survive verbatim.
  assert.match(body, /^max_voice_distance=48$/m);
  assert.match(body, /^# operator note$/m);
  assert.match(body, /^enable_groups=true$/m);
});

test("mergeProperties leaves a `#`-commented assignment untouched", () => {
  const body = mergeProperties("#port=9", { port: "24454" });
  // The commented line is preserved; the managed key is appended fresh.
  assert.match(body, /^#port=9$/m);
  assert.match(body, /^port=24454$/m);
});

test("isSafeModConfigPath rejects traversal, absolute, and backslash paths", () => {
  assert.equal(isSafeModConfigPath("voicechat/voicechat-server.properties"), true);
  assert.equal(isSafeModConfigPath("a/b/c.toml"), true);
  assert.equal(isSafeModConfigPath("../escape.toml"), false);
  assert.equal(isSafeModConfigPath("a/../../escape"), false);
  assert.equal(isSafeModConfigPath("/etc/passwd"), false);
  assert.equal(isSafeModConfigPath("a\\b"), false);
  assert.equal(isSafeModConfigPath(""), false);
  assert.equal(isSafeModConfigPath("a//b"), false);
});

test("sanitizeLoadoutModConfig lower-cases slugs and drops empty values", () => {
  const out = sanitizeLoadoutModConfig([
    {
      slug: "Simple-Voice-Chat",
      path: "voicechat/voicechat-server.properties",
      format: "properties",
      values: { max_voice_distance: "48", codec: "" },
    },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.slug, "simple-voice-chat");
  assert.deepEqual(out[0]!.values, { max_voice_distance: "48" });
});

test("sanitizeLoadoutModConfig drops a file with no managed values", () => {
  const out = sanitizeLoadoutModConfig([
    { slug: "x", path: "x.properties", format: "properties", values: { a: "" } },
  ]);
  assert.deepEqual(out, []);
});

test("modConfigEqual is order-insensitive across files and value keys", () => {
  const a: LoadoutModConfig = [
    { slug: "a", path: "a.properties", format: "properties", values: { x: "1", y: "2" } },
    { slug: "b", path: "b.properties", format: "properties", values: { z: "3" } },
  ];
  const reordered: LoadoutModConfig = [
    { slug: "b", path: "b.properties", format: "properties", values: { z: "3" } },
    { slug: "a", path: "a.properties", format: "properties", values: { y: "2", x: "1" } },
  ];
  const changed: LoadoutModConfig = [
    { slug: "a", path: "a.properties", format: "properties", values: { x: "9", y: "2" } },
    { slug: "b", path: "b.properties", format: "properties", values: { z: "3" } },
  ];
  assert.equal(modConfigEqual(a, reordered), true);
  assert.equal(modConfigEqual([], []), true);
  assert.equal(modConfigEqual(a, [a[0]!]), false);
  assert.equal(modConfigEqual(a, changed), false);
});

test("sanitizeLoadoutModConfig throws on an unsafe path", () => {
  assert.throws(
    () =>
      sanitizeLoadoutModConfig([
        {
          slug: "x",
          path: "../../etc/cron.d/evil",
          format: "properties",
          values: { a: "1" },
        },
      ]),
    /unsafe mod-config path/,
  );
});
