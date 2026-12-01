import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const execFileAsync = promisify(execFile);
const script = fileURLToPath(
  new URL("../templates/minecraft-smart-sleep-entrypoint.sh", import.meta.url),
);
const rootScript = fileURLToPath(
  new URL("../../../minecraft-smart-sleep-entrypoint.sh", import.meta.url),
);

function bashPath(file: string): string {
  if (process.platform !== "win32") return file;
  return file
    .replace(
      /^([A-Za-z]):\\/,
      (_, drive: string) => `/mnt/${drive.toLowerCase()}/`,
    )
    .replaceAll("\\", "/");
}

async function runEntrypoint(
  version: string,
  seconds: string,
  maxTickTime = "120000",
): Promise<Map<string, string>> {
  const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;
  const command = [
    `VERSION=${quote(version)}`,
    `PAUSE_WHEN_EMPTY_SECONDS=${quote(seconds)}`,
    `MAX_TICK_TIME=${quote(maxTickTime)}`,
    "BEACON_MINECRAFT_START=env",
    "bash",
    quote(bashPath(script)),
  ].join(" ");
  const { stdout } = await execFileAsync("bash", ["-c", command]);
  return new Map(
    stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.split(/=(.*)/s).slice(0, 2) as [string, string]),
  );
}

test("pre-start wrapper makes legacy autopause and watchdog safety atomic", {
  skip: process.platform === "win32",
}, async () => {
  const env = await runEntrypoint("1.21.1", "60");
  assert.equal(env.get("ENABLE_AUTOPAUSE"), "TRUE");
  assert.equal(env.get("MAX_TICK_TIME"), "-1");
  assert.equal(env.get("AUTOPAUSE_BEACON_MAX_TICK_TIME_ORIGINAL"), "120000");
});

test("repository and deployed smart-sleep wrappers stay identical", async () => {
  assert.equal(await readFile(rootScript, "utf8"), await readFile(script, "utf8"));
});

test("pre-start wrapper leaves native and disabled watchdog values untouched", {
  skip: process.platform === "win32",
}, async () => {
  const native = await runEntrypoint("26.1.2", "60");
  assert.equal(native.get("ENABLE_AUTOPAUSE"), "FALSE");
  assert.equal(native.get("MAX_TICK_TIME"), "120000");

  const disabled = await runEntrypoint("1.21.1", "0");
  assert.equal(disabled.get("ENABLE_AUTOPAUSE"), "FALSE");
  assert.equal(disabled.get("MAX_TICK_TIME"), "120000");
});

test("pre-start wrapper normalizes bad timeouts and fails unknown versions safe", {
  skip: process.platform === "win32",
}, async () => {
  const env = await runEntrypoint("SNAPSHOT", "not-a-number");
  assert.equal(env.get("PAUSE_WHEN_EMPTY_SECONDS"), "60");
  assert.equal(env.get("AUTOPAUSE_TIMEOUT_EST"), "60");
  assert.equal(env.get("ENABLE_AUTOPAUSE"), "TRUE");
  assert.equal(env.get("MAX_TICK_TIME"), "-1");
});
