import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "yaml";
import {
  loaderUsesPaperGlobalConfig,
  writePaperHardeningConfig,
} from "./paper-hardening.js";

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "paper-harden-"));
}

function paperPath(dataDir: string): string {
  return join(dataDir, "config", "paper-global.yml");
}

test("only the Paper family uses paper-global.yml", () => {
  assert.equal(loaderUsesPaperGlobalConfig({ TYPE: "PAPER" }), true);
  assert.equal(loaderUsesPaperGlobalConfig({ TYPE: "PURPUR" }), true);
  assert.equal(loaderUsesPaperGlobalConfig({ TYPE: "FOLIA" }), true);
  assert.equal(loaderUsesPaperGlobalConfig({ TYPE: "FABRIC" }), false);
  assert.equal(loaderUsesPaperGlobalConfig({ TYPE: "VANILLA" }), false);
  assert.equal(loaderUsesPaperGlobalConfig({}), true); // default loader is Paper
});

test("creates a partial paper-global.yml with the hardened profile", async () => {
  const dataDir = await tempDir();
  const written = await writePaperHardeningConfig({
    dataDir,
    env: { TYPE: "PAPER" },
    enabled: true,
  });
  assert.equal(written, paperPath(dataDir));

  const doc = parse(await readFile(paperPath(dataDir), "utf8"));
  assert.equal(doc["packet-limiter"]["all-packets"].action, "KICK");
  assert.equal(doc["spam-limiter"]["incoming-packet-threshold"], 300);
  assert.equal(doc.misc["max-joins-per-tick"], 3);
});

test("is a no-op for a non-Paper loader", async () => {
  const dataDir = await tempDir();
  const written = await writePaperHardeningConfig({
    dataDir,
    env: { TYPE: "FABRIC" },
    enabled: true,
  });
  assert.equal(written, null);
  assert.equal(existsSync(paperPath(dataDir)), false);
});

test("merges into an existing file, preserving _version and unrelated keys", async () => {
  const dataDir = await tempDir();
  const dir = join(dataDir, "config");
  await mkdir(dir, { recursive: true });
  await writeFile(
    paperPath(dataDir),
    [
      "_version: 31",
      "misc:",
      "  max-joins-per-tick: 5",
      "  region-file-cache-size: 256",
      "chunk-loading:",
      "  autoconfig-send-distance: true",
      "",
    ].join("\n"),
    "utf8",
  );

  await writePaperHardeningConfig({ dataDir, env: { TYPE: "PAPER" }, enabled: true });
  const doc = parse(await readFile(paperPath(dataDir), "utf8"));

  // Our managed key is tightened...
  assert.equal(doc.misc["max-joins-per-tick"], 3);
  // ...while everything else survives.
  assert.equal(doc._version, 31);
  assert.equal(doc.misc["region-file-cache-size"], 256);
  assert.equal(doc["chunk-loading"]["autoconfig-send-distance"], true);
});

test("disable reverts a managed leaf but leaves operator-tuned values", async () => {
  const dataDir = await tempDir();
  const dir = join(dataDir, "config");
  await mkdir(dir, { recursive: true });
  // misc.max-joins-per-tick is at OUR managed value; the packet rate is not.
  await writeFile(
    paperPath(dataDir),
    [
      "misc:",
      "  max-joins-per-tick: 3",
      "packet-limiter:",
      "  all-packets:",
      "    max-packet-rate: 1000",
      "",
    ].join("\n"),
    "utf8",
  );

  await writePaperHardeningConfig({ dataDir, env: { TYPE: "PAPER" }, enabled: false });
  const doc = parse(await readFile(paperPath(dataDir), "utf8"));

  // Reverted (Paper backfills its default on next boot)...
  assert.equal(doc.misc["max-joins-per-tick"], undefined);
  // ...but the hand-tuned value the operator set is untouched.
  assert.equal(doc["packet-limiter"]["all-packets"]["max-packet-rate"], 1000);
});

test("disable on a missing file does nothing", async () => {
  const dataDir = await tempDir();
  const written = await writePaperHardeningConfig({
    dataDir,
    env: { TYPE: "PAPER" },
    enabled: false,
  });
  assert.equal(written, null);
  assert.equal(existsSync(paperPath(dataDir)), false);
});

test("re-running with no change does not rewrite", async () => {
  const dataDir = await tempDir();
  await writePaperHardeningConfig({ dataDir, env: { TYPE: "PAPER" }, enabled: true });
  const second = await writePaperHardeningConfig({
    dataDir,
    env: { TYPE: "PAPER" },
    enabled: true,
  });
  assert.equal(second, null);
});
