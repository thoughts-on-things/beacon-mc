import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyMinecraftLogLevel,
  parseTimestampedLogLines,
  startBootLogStream,
} from "./boot-log-stream.js";

test("parseTimestampedLogLines strips the docker timestamp and parses it", () => {
  const text =
    "2026-06-17T21:54:39.100Z [21:54:39 INFO]: Preparing spawn area: 21%\n" +
    "2026-06-17T21:54:40.250Z [21:54:40 INFO]: Done (28.4s)!\n";
  const lines = parseTimestampedLogLines(text);
  assert.deepEqual(
    lines.map((l) => l.text),
    ["[21:54:39 INFO]: Preparing spawn area: 21%", "[21:54:40 INFO]: Done (28.4s)!"],
  );
  assert.equal(lines[0]!.tsMs, Date.parse("2026-06-17T21:54:39.100Z"));
  assert.equal(lines[1]!.tsMs, Date.parse("2026-06-17T21:54:40.250Z"));
});

test("parseTimestampedLogLines drops a trailing partial line (no newline yet)", () => {
  const text =
    "2026-06-17T21:54:39.100Z [21:54:39 INFO]: full line\n" +
    "2026-06-17T21:54:40.000Z [21:54:40 INFO]: partial without newline";
  const lines = parseTimestampedLogLines(text);
  // The partial tail is withheld; the next poll re-fetches it whole.
  assert.deepEqual(
    lines.map((l) => l.text),
    ["[21:54:39 INFO]: full line"],
  );
});

test("parseTimestampedLogLines skips lines without a parseable timestamp", () => {
  const text = "not-a-timestamp here is a line\n";
  assert.deepEqual(parseTimestampedLogLines(text), []);
});

test("classifyMinecraftLogLevel reads the bracketed level header only", () => {
  assert.equal(
    classifyMinecraftLogLevel("[21:54:39 INFO]: Preparing spawn area"),
    "info",
  );
  assert.equal(
    classifyMinecraftLogLevel("[21:54:39 WARN]: Ambiguous plugin name"),
    "warn",
  );
  assert.equal(
    classifyMinecraftLogLevel("[21:54:39] [Server thread/ERROR]: Exception"),
    "error",
  );
  assert.equal(
    classifyMinecraftLogLevel("[21:54:39] [Server thread/FATAL]: crash"),
    "error",
  );
  // The word "error" in the message body (not the header) stays info.
  assert.equal(
    classifyMinecraftLogLevel("[21:54:39 INFO]: handled an error gracefully"),
    "info",
  );
  // No bracketed header (e.g. a bare stack-trace line) defaults to info.
  assert.equal(classifyMinecraftLogLevel("\tat java.base/...(Thread.java)"), "info");
});

// Drives the pump with a scripted docker client and a real (tiny) sleep so the
// loop yields between polls. Each test starts the stream, lets it churn the
// scripted windows, then stops and asserts on what was forwarded.
function fakeDocker(windows: string[]) {
  let call = 0;
  return {
    tailLogs: async () => {
      const out = windows[call] ?? "";
      call += 1;
      return out;
    },
  };
}

const tick = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

test("startBootLogStream forwards each new line once and maps levels", async () => {
  const base = 1_700_000_000_000;
  const iso = (offset: number) => new Date(base + offset).toISOString();
  const lineA = `${iso(1_000)} [21:00:00 INFO]: Starting minecraft server`;
  const lineB = `${iso(2_000)} [21:00:01 WARN]: Ambiguous plugin`;
  const lineC = `${iso(3_000)} [21:00:02] [Server thread/ERROR]: boom`;

  const collected: { level: string; text: string }[] = [];
  const stream = startBootLogStream({
    docker: fakeDocker([
      `${lineA}\n${lineB}\n`,
      // Second poll repeats A+B (deduped) and adds C.
      `${lineA}\n${lineB}\n${lineC}\n`,
      "",
    ]),
    containerName: "minecraft",
    sinceMs: base,
    emit: (l) => collected.push(l),
    sleep: () => tick(1),
    pollIntervalMs: 1,
  });

  await tick(40);
  await stream.stop();

  assert.deepEqual(collected, [
    { level: "info", text: "[21:00:00 INFO]: Starting minecraft server" },
    { level: "warn", text: "[21:00:01 WARN]: Ambiguous plugin" },
    { level: "error", text: "[21:00:02] [Server thread/ERROR]: boom" },
  ]);
});

test("startBootLogStream caps the live stream and notes truncation", async () => {
  const base = 1_700_000_000_000;
  const iso = (offset: number) => new Date(base + offset).toISOString();
  const window = [1, 2, 3, 4, 5]
    .map((n) => `${iso(n * 1_000)} [21:00:0${n} INFO]: line ${n}`)
    .join("\n") + "\n";

  const collected: { level: string; text: string }[] = [];
  const stream = startBootLogStream({
    docker: fakeDocker([window, ""]),
    containerName: "minecraft",
    sinceMs: base,
    emit: (l) => collected.push(l),
    sleep: () => tick(1),
    pollIntervalMs: 1,
    maxLines: 2,
  });

  await tick(40);
  await stream.stop();

  assert.equal(collected.length, 3); // 2 real lines + 1 truncation notice
  assert.equal(collected[0]!.text, "[21:00:01 INFO]: line 1");
  assert.equal(collected[1]!.text, "[21:00:02 INFO]: line 2");
  assert.match(collected[2]!.text, /live server log truncated after 2 lines/);
});

test("startBootLogStream survives a docker read error and keeps polling", async () => {
  const base = 1_700_000_000_000;
  const iso = (offset: number) => new Date(base + offset).toISOString();
  const good = `${iso(1_000)} [21:00:00 INFO]: recovered\n`;

  let call = 0;
  const collected: { level: string; text: string }[] = [];
  const stream = startBootLogStream({
    docker: {
      tailLogs: async () => {
        call += 1;
        if (call === 1) throw new Error("docker hiccup");
        return call === 2 ? good : "";
      },
    },
    containerName: "minecraft",
    sinceMs: base,
    emit: (l) => collected.push(l),
    sleep: () => tick(1),
    pollIntervalMs: 1,
  });

  await tick(40);
  await stream.stop();

  assert.deepEqual(collected, [
    { level: "info", text: "[21:00:00 INFO]: recovered" },
  ]);
});
