import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampSparkProfileSeconds,
  hasSpark,
  parseSparkReportUrl,
  sparkBundledWithServer,
  SPARK_PROFILE_DEFAULT_SECONDS,
  SPARK_PROFILE_MAX_SECONDS,
  SPARK_PROFILE_MIN_SECONDS,
} from "./spark.js";
import { getLoaderById, type ServerLoader } from "./server-loader.js";

const loader = (id: string): ServerLoader => getLoaderById(id)!;

test("hasSpark detects the spark slug in a MODRINTH_PROJECTS value", () => {
  assert.equal(hasSpark("spark"), true);
  assert.equal(hasSpark("simple-voice-chat,spark"), true);
  assert.equal(hasSpark("spark:abc123"), true);
  assert.equal(hasSpark("SPARK"), true);
  assert.equal(hasSpark("simple-voice-chat"), false);
  assert.equal(hasSpark(""), false);
  assert.equal(hasSpark(null), false);
  assert.equal(hasSpark(undefined), false);
});

test("clampSparkProfileSeconds keeps durations in range with a sane default", () => {
  assert.equal(clampSparkProfileSeconds(15), 15);
  assert.equal(clampSparkProfileSeconds(1), SPARK_PROFILE_MIN_SECONDS);
  assert.equal(clampSparkProfileSeconds(9999), SPARK_PROFILE_MAX_SECONDS);
  assert.equal(clampSparkProfileSeconds(12.4), 12);
  assert.equal(clampSparkProfileSeconds(undefined), SPARK_PROFILE_DEFAULT_SECONDS);
  assert.equal(clampSparkProfileSeconds(NaN), SPARK_PROFILE_DEFAULT_SECONDS);
});

test("parseSparkReportUrl extracts the spark viewer link", () => {
  assert.equal(
    parseSparkReportUrl("Profiler stopped & uploaded. View: https://spark.lucko.me/abc123XYZ"),
    "https://spark.lucko.me/abc123XYZ",
  );
});

test("parseSparkReportUrl strips Minecraft formatting codes and trailing punctuation", () => {
  assert.equal(
    parseSparkReportUrl("§7Report: §bhttps://spark.lucko.me/abc123§r."),
    "https://spark.lucko.me/abc123",
  );
});

test("parseSparkReportUrl falls back to any URL, else null", () => {
  assert.equal(parseSparkReportUrl("see https://bytebin.lucko.me/xyz now"), "https://bytebin.lucko.me/xyz");
  assert.equal(parseSparkReportUrl("Unknown or incomplete command"), null);
  assert.equal(parseSparkReportUrl(""), null);
});

test("parseSparkReportUrl with sparkHostOnly matches only the spark host", () => {
  // Used when scanning the console feed: an unrelated link must not match.
  assert.equal(
    parseSparkReportUrl("https://spark.lucko.me/abc123", { sparkHostOnly: true }),
    "https://spark.lucko.me/abc123",
  );
  assert.equal(
    parseSparkReportUrl("Map render done: https://example.com/map", { sparkHostOnly: true }),
    null,
  );
  assert.equal(
    parseSparkReportUrl("see https://bytebin.lucko.me/xyz now", { sparkHostOnly: true }),
    null,
  );
});

test("sparkBundledWithServer is true only for Paper/Purpur on 1.21+", () => {
  // Paper/Purpur bundle spark from 1.21 on.
  assert.equal(sparkBundledWithServer(loader("paper"), "1.21"), true);
  assert.equal(sparkBundledWithServer(loader("paper"), "1.21.4"), true);
  assert.equal(sparkBundledWithServer(loader("purpur"), "1.21.8"), true);
  assert.equal(sparkBundledWithServer(loader("paper"), "26.1.2"), true);
  // Older Paper predates the bundle.
  assert.equal(sparkBundledWithServer(loader("paper"), "1.20.4"), false);
  assert.equal(sparkBundledWithServer(loader("purpur"), "1.19"), false);
  // Folia and the mod loaders don't bundle the Modrinth-less plugin via this
  // heuristic (Folia readiness is detected live instead).
  assert.equal(sparkBundledWithServer(loader("folia"), "1.21.4"), false);
  assert.equal(sparkBundledWithServer(loader("fabric"), "1.21.4"), false);
  assert.equal(sparkBundledWithServer(loader("vanilla"), "1.21.4"), false);
  // Unknown / empty versions never claim the bundle.
  assert.equal(sparkBundledWithServer(loader("paper"), ""), false);
  assert.equal(sparkBundledWithServer(loader("paper"), "not-a-version"), false);
  assert.equal(sparkBundledWithServer(loader("paper"), null), false);
});
