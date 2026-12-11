import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parse } from "smol-toml";
import {
  generateManagementSecret,
  readManagementSecret,
  renderPumpkinConfig,
  writePumpkinConfig,
} from "./pumpkin-config.js";

const SECRET = "A".repeat(40);
const render = (existing: string | null, env: Record<string, string> = {}) =>
  parse(renderPumpkinConfig(existing, env, { newSecret: () => SECRET })) as Record<string, any>;

test("Beacon's invariants hold on every render, whatever the file said", () => {
  const config = render(`
white_list = false
[networking.java]
online_mode = false
[networking.bedrock]
enabled = true
[networking.query]
enabled = true
`);
  assert.equal(config.white_list, true);
  assert.equal(config.enforce_whitelist, true);
  assert.equal(config.networking.java.online_mode, true);
  assert.equal(config.networking.java.encryption, true);
  assert.equal(config.networking.bedrock.enabled, false);
  assert.equal(config.networking.query.enabled, false);
  assert.deepEqual({ ...config.networking.management }, {
    enabled: true,
    address: "0.0.0.0:25585",
    secret: SECRET,
  });
  assert.equal(config.logging.file, "latest.log");
});

test("settings map onto Pumpkin's keys and types", () => {
  const config = render(null, {
    MOTD: "Hello §6world",
    MAX_PLAYERS: "12",
    VIEW_DISTANCE: "200",
    DIFFICULTY: "hard",
    MODE: "1",
    HARDCORE: "true",
    SEED: " 12345 ",
    LEVEL: "survival",
    // No Pumpkin equivalent: ignored.
    MEMORY: "4G",
  });
  assert.equal(config.networking.java.motd, "Hello §6world");
  assert.equal(config.networking.java.max_players, 12);
  assert.equal(config.networking.java.view_distance, 64);
  assert.equal(config.default_difficulty, "Hard");
  assert.equal(config.default_gamemode, "Creative");
  assert.equal(config.hardcore, true);
  assert.equal(config.seed, "12345");
  assert.equal(config.default_level_name, "survival");
  assert.equal("MEMORY" in config, false);
});

test("unparseable values leave the file's own value alone", () => {
  const config = render(`default_difficulty = "Easy"\n`, { DIFFICULTY: "brutal", HARDCORE: "maybe" });
  assert.equal(config.default_difficulty, "Easy");
  assert.equal("hardcore" in config, false);
});

test("the operator's other keys survive, and a valid secret is kept", () => {
  const kept = "b".repeat(40);
  const config = render(`
tps = 30.0
[networking.management]
secret = "${kept}"
[pvp]
enabled = false
`);
  assert.equal(config.tps, 30);
  assert.equal(config.pvp.enabled, false);
  assert.equal(config.networking.management.secret, kept);
});

test("an invalid secret is replaced, and a broken file is rebuilt", () => {
  assert.equal(render(`[networking.management]\nsecret = "short"\n`).networking.management.secret, SECRET);
  assert.equal(render("this is = = not toml").white_list, true);
});

test("generated secrets are 40 alphanumerics", () => {
  const secret = generateManagementSecret();
  assert.match(secret, /^[A-Za-z0-9]{40}$/);
  assert.notEqual(secret, generateManagementSecret());
});

test("writePumpkinConfig writes the file readManagementSecret reads back", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "beacon-pumpkin-"));
  assert.equal(readManagementSecret(dir), null);
  const file = await writePumpkinConfig(dir, { MOTD: "hi" });
  const secret = readManagementSecret(dir);
  assert.match(secret ?? "", /^[A-Za-z0-9]{40}$/);
  // A second write keeps it.
  await writePumpkinConfig(dir, { MOTD: "again" });
  assert.equal(readManagementSecret(dir), secret);
  assert.match(readFileSync(file, "utf8"), /motd = "again"/);
});
