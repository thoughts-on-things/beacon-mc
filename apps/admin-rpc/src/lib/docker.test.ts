import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeLogStream,
  findPullStreamError,
  parseContainerStats,
  parseInspect,
} from "./docker.js";

test("findPullStreamError reads Docker's real NDJSON pull stream", () => {
  // A successful pull: only status lines, no error.
  const okStream = [
    '{"status":"Pulling from itzg/minecraft-server","id":"java21"}',
    '{"status":"Pulling fs layer","progressDetail":{},"id":"abc123"}',
    '{"status":"Download complete","id":"abc123"}',
    '{"status":"Status: Downloaded newer image for itzg/minecraft-server:java21"}',
  ].join("\n");
  assert.equal(findPullStreamError(okStream), null);

  // A failed pull: dockerd returns HTTP 200 but emits an error line. This is
  // the footgun the scan exists for — the shape matches Docker's actual output.
  const errStream = [
    '{"status":"Pulling from itzg/minecraft-server","id":"bad-tag"}',
    '{"errorDetail":{"message":"manifest for itzg/minecraft-server:bad-tag not found"},"error":"manifest for itzg/minecraft-server:bad-tag not found"}',
  ].join("\n");
  assert.equal(
    findPullStreamError(errStream),
    "manifest for itzg/minecraft-server:bad-tag not found",
  );

  // Tolerates blank lines and a trailing partial line.
  assert.equal(findPullStreamError('{"status":"x"}\n\n{"status'), null);
  assert.equal(findPullStreamError(""), null);
});

test("parseInspect normalises the docker inspect payload", () => {
  const json = {
    Id: "abc123",
    Name: "/minecraft",
    Image: "itzg/minecraft-server:java25",
    State: {
      Status: "running",
      Running: true,
      StartedAt: "2026-05-13T10:00:00.000Z",
      ExitCode: 0,
      Health: { Status: "healthy" },
    },
  };
  const out = parseInspect(json);
  assert.equal(out.id, "abc123");
  // Name strips the leading slash docker emits.
  assert.equal(out.name, "minecraft");
  assert.equal(out.running, true);
  assert.equal(out.health, "healthy");
  assert.equal(out.exitCode, 0);
});

test("parseInspect maps missing Health to 'none' so callers can short-circuit", () => {
  const out = parseInspect({
    Id: "x",
    State: { Status: "running", Running: true },
  });
  assert.equal(out.health, "none");
});

test("parseInspect surfaces unhealthy as the explicit value (no smoothing)", () => {
  const out = parseInspect({
    Id: "x",
    State: { Status: "running", Running: true, Health: { Status: "unhealthy" } },
  });
  assert.equal(out.health, "unhealthy");
});

test("decodeLogStream parses docker's 8-byte multiplexed frames", () => {
  const payload1 = Buffer.from("hello\n", "utf8");
  const payload2 = Buffer.from("world\n", "utf8");
  const buf = Buffer.concat([
    frame(1, payload1),
    frame(2, payload2),
  ]);
  assert.equal(decodeLogStream(buf), "hello\nworld\n");
});

test("decodeLogStream falls back to raw bytes for TTY-mode containers", () => {
  // No 8-byte header → treat as plain.
  const buf = Buffer.from("plain tty stream\n", "utf8");
  assert.equal(decodeLogStream(buf), "plain tty stream\n");
});

test("decodeLogStream returns the empty string for an empty buffer", () => {
  assert.equal(decodeLogStream(Buffer.alloc(0)), "");
});

test("decodeLogStream tolerates a truncated trailing frame (mid-payload)", () => {
  // Valid frame then a partial frame at the end: should return the
  // complete frames and skip the partial tail.
  const ok = frame(1, Buffer.from("first\n", "utf8"));
  const partialHeader = Buffer.from([1, 0, 0, 0, 0, 0, 0, 100]); // claims 100 bytes
  const partialPayload = Buffer.from("not enough", "utf8");
  const buf = Buffer.concat([ok, partialHeader, partialPayload]);
  assert.equal(decodeLogStream(buf), "first\n");
});

test("parseContainerStats subtracts reclaimable cache (cgroup v2)", () => {
  const out = parseContainerStats({
    memory_stats: {
      usage: 8 * 2 ** 30,
      limit: 12 * 2 ** 30,
      stats: { inactive_file: 1 * 2 ** 30 },
    },
  });
  assert.equal(out.memoryUsageBytes, 7 * 2 ** 30);
  assert.equal(out.memoryLimitBytes, 12 * 2 ** 30);
});

test("parseContainerStats falls back to cgroup v1 `cache`", () => {
  const out = parseContainerStats({
    memory_stats: {
      usage: 5 * 2 ** 30,
      limit: 8 * 2 ** 30,
      stats: { cache: 2 * 2 ** 30 },
    },
  });
  assert.equal(out.memoryUsageBytes, 3 * 2 ** 30);
});

test("parseContainerStats computes CPU% from the two-sample delta", () => {
  const out = parseContainerStats({
    cpu_stats: {
      cpu_usage: { total_usage: 2_000 },
      system_cpu_usage: 20_000,
      online_cpus: 4,
    },
    precpu_stats: {
      cpu_usage: { total_usage: 1_000 },
      system_cpu_usage: 10_000,
    },
    memory_stats: { usage: 1, limit: 2, stats: {} },
  });
  // cpuDelta 1000 / systemDelta 10000 * 4 cores * 100 = 40
  assert.equal(out.cpuPercent, 40);
});

test("parseContainerStats returns null CPU% with no prior sample", () => {
  const out = parseContainerStats({
    cpu_stats: { cpu_usage: { total_usage: 2_000 }, system_cpu_usage: 20_000 },
    precpu_stats: {},
    memory_stats: { usage: 1, limit: 2 },
  });
  assert.equal(out.cpuPercent, null);
});

test("parseContainerStats treats a missing memory limit as null", () => {
  const out = parseContainerStats({ memory_stats: { usage: 100, limit: 0 } });
  assert.equal(out.memoryLimitBytes, null);
  assert.equal(out.memoryUsageBytes, 100);
});

function frame(stream: 1 | 2, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}
