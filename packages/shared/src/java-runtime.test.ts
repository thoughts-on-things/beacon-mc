import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyJavaMajor,
  detectRequiredJavaFromLog,
  isBeaconInternalEnvKey,
  isValidJavaOverride,
  javaMajorFromTag,
  parseImageRef,
  parseJavaOverride,
  planJavaSelfHeal,
  requiredJavaMajor,
  resolveServerImage,
  SERVER_JAVA_OVERRIDE_ENV_KEY,
} from "./java-runtime.js";

test("requiredJavaMajor maps documented Mojang cutoffs", () => {
  assert.equal(requiredJavaMajor("1.8"), 8);
  assert.equal(requiredJavaMajor("1.16.5"), 8);
  assert.equal(requiredJavaMajor("1.17"), 16);
  assert.equal(requiredJavaMajor("1.17.1"), 16);
  assert.equal(requiredJavaMajor("1.18"), 17);
  assert.equal(requiredJavaMajor("1.20.4"), 17);
  assert.equal(requiredJavaMajor("1.20.5"), 21);
  assert.equal(requiredJavaMajor("1.21"), 21);
  assert.equal(requiredJavaMajor("1.21.11"), 21);
});

test("requiredJavaMajor maps the year-based 26.x line to Java 25", () => {
  assert.equal(requiredJavaMajor("26"), 25);
  assert.equal(requiredJavaMajor("26.1"), 25);
  assert.equal(requiredJavaMajor("26.1.2"), 25);
  assert.equal(requiredJavaMajor("26.2"), 25);
  assert.equal(requiredJavaMajor("26.3"), 25);
  assert.equal(requiredJavaMajor("26.99.9"), 25);
});

test("requiredJavaMajor returns null above the verified band and for non-releases", () => {
  // The regression guard: a forward version must not be rewritten down.
  assert.equal(requiredJavaMajor("27"), null);
  assert.equal(requiredJavaMajor("27.1"), null);
  assert.equal(requiredJavaMajor("30.1"), null);
  // Nothing shipped between 1.21.x and 26.1; don't invent a band for it.
  assert.equal(requiredJavaMajor("1.22"), null);
  assert.equal(requiredJavaMajor("2.0"), null);
  assert.equal(requiredJavaMajor("25.4"), null);
  // Snapshots / junk parse to null so derivation keeps the current image.
  assert.equal(requiredJavaMajor("24w14a"), null);
  assert.equal(requiredJavaMajor(""), null);
  assert.equal(requiredJavaMajor("latest"), null);
});

test("parseImageRef splits name and tag, not registry ports", () => {
  assert.deepEqual(parseImageRef("itzg/minecraft-server:java21-alpine"), {
    name: "itzg/minecraft-server",
    tag: "java21-alpine",
  });
  assert.deepEqual(parseImageRef("itzg/minecraft-server"), {
    name: "itzg/minecraft-server",
    tag: "latest",
  });
  assert.deepEqual(parseImageRef("registry:5000/mc/server:java21"), {
    name: "registry:5000/mc/server",
    tag: "java21",
  });
});

test("javaMajorFromTag reads itzg-style java tags", () => {
  assert.equal(javaMajorFromTag("java21"), 21);
  assert.equal(javaMajorFromTag("java25-alpine"), 25);
  assert.equal(javaMajorFromTag("latest"), null);
  assert.equal(javaMajorFromTag("stable"), null);
});

test("applyJavaMajor rewrites the major and preserves repo + variant suffix", () => {
  assert.equal(
    applyJavaMajor("itzg/minecraft-server:java25-alpine", 21),
    "itzg/minecraft-server:java21-alpine",
  );
  assert.equal(
    applyJavaMajor("itzg/minecraft-server:java25", 21),
    "itzg/minecraft-server:java21",
  );
  // Non-javaNN base tags can't be rewritten.
  assert.equal(applyJavaMajor("itzg/minecraft-server:latest", 21), null);
});

test("parseJavaOverride accepts a bare major or a full image, rejects the rest", () => {
  assert.deepEqual(parseJavaOverride("21"), { kind: "major", major: 21 });
  assert.deepEqual(parseJavaOverride(" 8 "), { kind: "major", major: 8 });
  assert.deepEqual(parseJavaOverride("itzg/minecraft-server:java21"), {
    kind: "image",
    image: "itzg/minecraft-server:java21",
  });
  assert.equal(parseJavaOverride(""), null);
  assert.equal(parseJavaOverride("java21"), null); // ambiguous bare tag
  assert.equal(parseJavaOverride("nonsense"), null);
  assert.equal(parseJavaOverride("999"), null); // out of range
  assert.equal(isValidJavaOverride(""), true);
  assert.equal(isValidJavaOverride("21"), true);
  assert.equal(isValidJavaOverride("java21"), false);
});

test("isBeaconInternalEnvKey matches the BEACON_ prefix case-insensitively", () => {
  assert.equal(isBeaconInternalEnvKey(SERVER_JAVA_OVERRIDE_ENV_KEY), true);
  assert.equal(isBeaconInternalEnvKey("beacon_anything"), true);
  assert.equal(isBeaconInternalEnvKey("VERSION"), false);
});

test("resolveServerImage swaps a modded loader off a too-new JRE", () => {
  // The motivating bug: NeoForge 1.21.1 on a java25 image.
  const r = resolveServerImage({
    currentImage: "itzg/minecraft-server:java25-alpine",
    mcVersion: "1.21.1",
    loaderKind: "mod",
  });
  assert.equal(r.image, "itzg/minecraft-server:java21-alpine");
  assert.equal(r.changed, true);
});

test("resolveServerImage leaves a plugin server on a newer-than-required JRE", () => {
  // Paper runs fine on newer Java: don't gratuitously downgrade it.
  const r = resolveServerImage({
    currentImage: "itzg/minecraft-server:java25",
    mcVersion: "1.21.4",
    loaderKind: "plugin",
  });
  assert.equal(r.image, "itzg/minecraft-server:java25");
  assert.equal(r.changed, false);
});

test("resolveServerImage keeps the image for a forward (unmapped) version", () => {
  for (const currentImage of [
    "itzg/minecraft-server:java25",
    "itzg/minecraft-server:java21",
  ]) {
    const r = resolveServerImage({
      currentImage,
      mcVersion: "27.1",
      loaderKind: "plugin",
    });
    assert.equal(r.image, currentImage);
    assert.equal(r.changed, false);
  }
});

test("resolveServerImage moves a 26.x server off a Java 21 image up front", () => {
  // The switch that previously relied on the boot-log self-heal: a loadout
  // leaving NeoForge 1.21.1 (java21) for Paper 26.x.
  const plugin = resolveServerImage({
    currentImage: "itzg/minecraft-server:java21",
    mcVersion: "26.2",
    loaderKind: "plugin",
  });
  assert.equal(plugin.image, "itzg/minecraft-server:java25");
  assert.equal(plugin.changed, true);

  const mod = resolveServerImage({
    currentImage: "itzg/minecraft-server:java21-alpine",
    mcVersion: "26.1.2",
    loaderKind: "mod",
  });
  assert.equal(mod.image, "itzg/minecraft-server:java25-alpine");
  assert.equal(mod.changed, true);

  const already = resolveServerImage({
    currentImage: "itzg/minecraft-server:java25",
    mcVersion: "26.3",
    loaderKind: "plugin",
  });
  assert.equal(already.changed, false);
});

test("resolveServerImage bumps any loader up off a too-old JRE", () => {
  const r = resolveServerImage({
    currentImage: "itzg/minecraft-server:java17",
    mcVersion: "1.21.1",
    loaderKind: "plugin",
  });
  assert.equal(r.image, "itzg/minecraft-server:java21");
  assert.equal(r.changed, true);
});

test("resolveServerImage honours an explicit major override over the derived value", () => {
  const r = resolveServerImage({
    currentImage: "itzg/minecraft-server:java25",
    mcVersion: "1.21.4",
    loaderKind: "plugin", // derive would keep java25
    override: "21",
  });
  assert.equal(r.image, "itzg/minecraft-server:java21");
  assert.equal(r.changed, true);
});

test("resolveServerImage uses a full-image override verbatim", () => {
  const r = resolveServerImage({
    currentImage: "itzg/minecraft-server:java25",
    mcVersion: "1.21.1",
    loaderKind: "mod",
    override: "ghcr.io/example/mc:java21-graalvm",
  });
  assert.equal(r.image, "ghcr.io/example/mc:java21-graalvm");
  assert.equal(r.changed, true);
});

test("resolveServerImage keeps a non-javaNN base tag and points at the override", () => {
  const r = resolveServerImage({
    currentImage: "itzg/minecraft-server:latest",
    mcVersion: "1.21.1",
    loaderKind: "mod",
  });
  assert.equal(r.image, "itzg/minecraft-server:latest");
  assert.equal(r.changed, false);
  assert.match(r.reason, new RegExp(SERVER_JAVA_OVERRIDE_ENV_KEY));
});

test("detectRequiredJavaFromLog reads the itzg 'requires Java N' floor", () => {
  assert.equal(
    detectRequiredJavaFromLog(
      "Minecraft 26.1 and newer requires running the server with Java 25 or above.",
    ),
    25,
  );
  assert.equal(
    detectRequiredJavaFromLog("This server requires Java 21 or newer to run"),
    21,
  );
  assert.equal(detectRequiredJavaFromLog("needs Java 17 or higher"), 17);
});

test("detectRequiredJavaFromLog reads an UnsupportedClassVersionError", () => {
  // class file version 69.0 → Java 25 (major = classfile - 44).
  assert.equal(
    detectRequiredJavaFromLog(
      "java.lang.UnsupportedClassVersionError: net/minecraft/Server has been " +
        "compiled by a more recent version of the Java Runtime (class file " +
        "version 69.0), this version of the Java Runtime only recognizes class " +
        "file versions up to 65.0",
    ),
    25,
  );
});

test("detectRequiredJavaFromLog returns null for unstructured failures", () => {
  assert.equal(detectRequiredJavaFromLog(""), null);
  assert.equal(
    detectRequiredJavaFromLog("Failed to load datapacks, can't proceed"),
    null,
  );
  // The modded too-new-JRE failure names no required major, so it can't be
  // healed from logs — keep it as a null (roll back, don't guess).
  assert.equal(
    detectRequiredJavaFromLog(
      "Unable to detect the module: cpw.mods.bootstraplauncher",
    ),
    null,
  );
});

test("planJavaSelfHeal rewrites a javaNN image to the required major", () => {
  const heal = planJavaSelfHeal(
    "Minecraft 26.1 and newer requires running the server with Java 25 or above.",
    "itzg/minecraft-server:java21",
  );
  assert.ok(heal);
  assert.equal(heal.major, 25);
  assert.equal(heal.image, "itzg/minecraft-server:java25");
});

test("planJavaSelfHeal preserves a variant suffix and is idempotent on the healed image", () => {
  assert.equal(
    planJavaSelfHeal(
      "requires Java 25 or above",
      "itzg/minecraft-server:java21-alpine",
    )?.image,
    "itzg/minecraft-server:java25-alpine",
  );
  // Already on the required major → nothing to do (guards the retry loop).
  assert.equal(
    planJavaSelfHeal(
      "requires Java 25 or above",
      "itzg/minecraft-server:java25",
    ),
    null,
  );
});

test("planJavaSelfHeal declines a non-javaNN tag or an unrelated failure", () => {
  // Can't safely rewrite :latest — we won't guess a tag that may not exist.
  assert.equal(
    planJavaSelfHeal(
      "requires Java 25 or above",
      "itzg/minecraft-server:latest",
    ),
    null,
  );
  assert.equal(
    planJavaSelfHeal("some unrelated crash", "itzg/minecraft-server:java21"),
    null,
  );
});
