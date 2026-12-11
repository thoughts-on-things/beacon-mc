import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { CONFIG_MANAGED_SECTIONS, verbs, type VerbName } from "../rpc/verbs.js";
import {
  CONFIG_SECTIONS,
  CONFIG_SECTION_KEYS,
  ConfigApplyError,
  ConfigPlanChangedError,
  ConfigPlanError,
  applyConfig,
  beaconConfigJsonSchema,
  configSectionForCall,
  exportConfig,
  parseBeaconConfig,
  planConfig,
  type BeaconConfig,
  type ConfigRpc,
} from "./index.js";

// ---------------------------------------------------------------------------
// A fake beacon: just enough admin-rpc to exercise export/plan/apply.

type Loadout = {
  id: string;
  name: string;
  description: string | null;
  worldName: string;
  env: Record<string, string>;
  modsEnv: string;
  modConfig: unknown[];
  clientMods: unknown[];
  clientLoader: string;
  clientLoaderVersion: string;
  shared: boolean;
  clientPackName: string | null;
  clientPackSummary: string | null;
  clientPackHash: string;
  createdAt: number;
  updatedAt: number;
  createdByUserId: string | null;
};

function loadout(overrides: Partial<Loadout>): Loadout {
  return {
    id: "lo_1",
    name: "survival",
    description: null,
    worldName: "world",
    env: { TYPE: "PAPER", VERSION: "26.3", DIFFICULTY: "normal" },
    modsEnv: "chunky",
    modConfig: [],
    clientMods: [],
    clientLoader: "",
    clientLoaderVersion: "",
    shared: false,
    clientPackName: null,
    clientPackSummary: null,
    clientPackHash: "",
    createdAt: 1,
    updatedAt: 1,
    createdByUserId: null,
    ...overrides,
  };
}

const MAP_CONFIG = {
  mapMode: "live",
  mapDimensions: "all",
  mapLivePlayers: true,
  mapDesktopClients: false,
  netherCeiling: null,
  renderThreadCount: 2,
  vantageMemoryMiB: 512,
  renderIntervalSeconds: 300,
  vantageScanIntervalSeconds: 10,
  vantagePrebake: true,
  flushBeforeRender: true,
  renderCaves: false,
  ambientLight: 0,
  defaultFlatView: false,
  defaultResolution: 1,
  vantageTileChunks: 4,
  vantageRadiusChunks: 0,
  vantageLightQuality: "smooth",
  vantageBiomeBlend: true,
  vantageCaveY: null,
  vantageGzipLevel: 6,
  vantageVersion: "latest",
};

function fakeBeacon() {
  const state = {
    loadouts: [loadout({})],
    activeLoadoutId: "lo_1" as string | null,
    appliedEnv: { TYPE: "PAPER", VERSION: "26.3", DIFFICULTY: "normal", LEVEL: "world", MODRINTH_PROJECTS: "chunky" } as Record<string, string>,
    schedule: {
      enabled: true,
      frequency: "daily",
      hourUtc: 4,
      dayOfWeek: 0,
      retentionLimit: 7,
      keepHourly: 0,
      keepDaily: 0,
      keepWeekly: 0,
      keepMonthly: 0,
      offsiteEnabled: false,
      offsiteFrequency: "daily",
    },
    announce: { enabled: false, startMessage: "start", finishMessage: "done" },
    capture: { skipRegenerableCaches: true },
    map: { ...MAP_CONFIG, vantageInstalledVersion: "0.17.0", vantageCustomBinary: false },
    announcer: { enabled: true, intervalMinutes: 30, message: "hi", announceCommands: true },
    managed: { sections: [] as string[], source: null as string | null, updatedAt: null, updatedByUserId: null },
  };
  const calls: { verb: VerbName; args: unknown }[] = [];
  let nextId = 2;

  const handlers: Partial<Record<VerbName, (args: any) => unknown>> = {
    "config.managed.get": () => state.managed,
    "config.managed.set": (args) => {
      state.managed = { ...state.managed, sections: args.sections, source: args.source };
      return state.managed;
    },
    "loadouts.list": () => ({
      activeLoadoutId: state.activeLoadoutId,
      current: {
        managedEnv: state.appliedEnv,
        liveEnv: state.appliedEnv,
        containerAvailable: true,
        modsEnv: state.appliedEnv.MODRINTH_PROJECTS ?? "",
        worldName: state.appliedEnv.LEVEL ?? "world",
        appliedModConfig: [],
        propertiesDrift: [],
      },
      loadouts: state.loadouts,
    }),
    "loadouts.save": (args) => {
      const existing = state.loadouts.find((l) => l.id === args.id);
      const saved = loadout({ ...existing, ...args, id: args.id ?? `lo_${nextId++}` });
      state.loadouts = [...state.loadouts.filter((l) => l.id !== saved.id), saved];
      return { loadout: saved, warnings: [] };
    },
    "loadouts.activate": (args) => {
      state.activeLoadoutId = args.id;
      return { operationId: "op_1", alreadyRunning: false };
    },
    "snapshot.schedule.get": () => ({
      schedule: state.schedule,
      lastRunAt: null,
      lastStatus: null,
      nextRunAt: null,
      offsiteLastRunAt: null,
      offsiteNextRunAt: null,
    }),
    "snapshot.schedule.set": (args) => {
      state.schedule = args;
      return handlers["snapshot.schedule.get"]!({});
    },
    "snapshot.announce.get": () => state.announce,
    "snapshot.announce.set": (args) => (state.announce = args),
    "snapshot.capture.get": () => state.capture,
    "snapshot.capture.set": (args) => (state.capture = args),
    "map.getConfig": () => state.map,
    "map.applyConfig": (args) => (state.map = { ...state.map, ...args }),
    "chat.announcer.get": () => state.announcer,
    "chat.announcer.set": (args) => (state.announcer = args),
  };

  const rpc: ConfigRpc = async (verb, args) => {
    calls.push({ verb, args });
    const handler = handlers[verb];
    if (!handler) throw new Error(`unexpected verb ${verb}`);
    // Validate like admin-rpc does, so the sections only send what the
    // dashboard could.
    verbs[verb].input.parse(args);
    return structuredClone(handler(args)) as never;
  };

  const writes = () =>
    calls.filter((c) => !c.verb.endsWith(".get") && !c.verb.endsWith(".list") && c.verb !== "map.getConfig");
  return { state, rpc, calls, writes };
}

function doc(spec: BeaconConfig["spec"], extra: Partial<BeaconConfig> = {}): BeaconConfig {
  const parsed = parseBeaconConfig({ apiVersion: "beacon-mc.io/v1", kind: "Beacon", spec, ...extra });
  if (!parsed.ok) throw new Error(parsed.issues.join("\n"));
  return parsed.config;
}

// ---------------------------------------------------------------------------

test("an exported document plans as a no-op", async () => {
  const beacon = fakeBeacon();
  const exported = await exportConfig(beacon.rpc);
  const reparsed = parseBeaconConfig(JSON.parse(JSON.stringify(exported)));
  assert.ok(reparsed.ok, reparsed.ok ? "" : reparsed.issues.join("\n"));
  const plan = await planConfig(beacon.rpc, reparsed.config);
  assert.equal(plan.hasChanges, false, JSON.stringify(plan, null, 2));
  assert.deepEqual(beacon.writes(), []);
});

test("export reports loadouts with mods as a list and the active name", async () => {
  const beacon = fakeBeacon();
  beacon.state.loadouts = [loadout({ modsEnv: "chunky,curseforge:jei:123" })];
  const exported = await exportConfig(beacon.rpc, { sections: ["loadouts"] });
  assert.deepEqual(Object.keys(exported.spec), ["loadouts"]);
  assert.equal(exported.spec.loadouts?.active, "survival");
  assert.deepEqual(exported.spec.loadouts?.items[0]?.mods, ["chunky", "curseforge:jei:123"]);
});

test("a partial settings section changes only the named keys", async () => {
  const beacon = fakeBeacon();
  const config = doc({ backups: { schedule: { hourUtc: 6 } }, map: { mapLivePlayers: false } });
  const plan = await planConfig(beacon.rpc, config);
  assert.deepEqual(
    plan.sections.flatMap((s) => s.changes.map((c) => `${s.section}.${c.path}`)),
    ["backups.schedule.hourUtc", "map.mapLivePlayers"],
  );
  assert.equal(plan.restartsServer, false);

  await applyConfig(beacon.rpc, config);
  assert.equal(beacon.state.schedule.hourUtc, 6);
  assert.equal(beacon.state.schedule.retentionLimit, 7);
  assert.equal(beacon.state.map.mapLivePlayers, false);
  assert.deepEqual(
    beacon.writes().map((c) => c.verb),
    ["snapshot.schedule.set", "map.applyConfig"],
  );
});

test("keys left out keep the beacon's value, even where it differs from the default", async () => {
  const beacon = fakeBeacon();
  Object.assign(beacon.state.schedule, {
    frequency: "hourly",
    keepHourly: 24,
    keepDaily: 7,
    keepWeekly: 4,
    keepMonthly: 6,
    offsiteEnabled: true,
    offsiteFrequency: "hourly",
  });
  beacon.state.announcer = { enabled: false, intervalMinutes: 45, message: "x", announceCommands: false };
  const config = doc({ backups: { schedule: { hourUtc: 5 } }, chat: { announcer: {} } });

  assert.deepEqual(config.spec.backups, { schedule: { hourUtc: 5 } });
  assert.deepEqual(config.spec.chat, { announcer: {} });
  const plan = await planConfig(beacon.rpc, config);
  assert.deepEqual(
    plan.sections.flatMap((s) => s.changes.map((c) => `${s.section}.${c.path}`)),
    ["backups.schedule.hourUtc"],
  );

  await applyConfig(beacon.rpc, config);
  assert.equal(beacon.state.schedule.offsiteEnabled, true);
  assert.equal(beacon.state.schedule.keepDaily, 7);
  assert.equal(beacon.state.announcer.announceCommands, false);
});

test("editing the active loadout saves it and applies it with one restart", async () => {
  const beacon = fakeBeacon();
  const config = doc({
    loadouts: {
      active: "survival",
      items: [
        {
          name: "survival",
          description: null,
          worldName: "world",
          env: { TYPE: "PAPER", VERSION: "26.3", DIFFICULTY: "hard" },
          mods: ["chunky"],
        },
      ],
    },
  });
  const plan = await planConfig(beacon.rpc, config);
  const loadouts = plan.sections[0]!;
  assert.deepEqual(loadouts.changes.map((c) => c.path), ["items.survival.env.DIFFICULTY"]);
  assert.equal(loadouts.restartsServer, true);
  assert.deepEqual(loadouts.server, [{ path: "DIFFICULTY", from: "normal", to: "hard" }]);
  assert.ok(loadouts.notes.every((n) => !n.includes("hard")));

  const result = await applyConfig(beacon.rpc, config);
  assert.deepEqual(result.operationIds, ["op_1"]);
  assert.deepEqual(beacon.writes().map((c) => c.verb), ["loadouts.save", "loadouts.activate"]);
  assert.equal((beacon.writes()[0]!.args as { id?: string }).id, "lo_1");
});

test("a new loadout that is not active is saved without a restart", async () => {
  const beacon = fakeBeacon();
  const config = doc({
    loadouts: {
      items: [
        {
          name: "creative",
          description: "Build server",
          worldName: "creative",
          env: { TYPE: "FABRIC", VERSION: "26.3" },
          mods: [],
        },
      ],
    },
  });
  const plan = await planConfig(beacon.rpc, config);
  assert.equal(plan.restartsServer, false);
  assert.ok(plan.sections[0]!.notes.some((n) => n.includes('"survival" is not in the file')));
  await applyConfig(beacon.rpc, config);
  assert.deepEqual(beacon.writes().map((c) => c.verb), ["loadouts.save"]);
  assert.equal(beacon.state.loadouts.length, 2);
});

test("switching the active loadout activates it after saving", async () => {
  const beacon = fakeBeacon();
  const config = doc({
    loadouts: {
      active: "creative",
      items: [
        { name: "creative", description: null, worldName: "creative", env: { TYPE: "FABRIC", VERSION: "26.3" }, mods: [] },
      ],
    },
  });
  const result = await applyConfig(beacon.rpc, config);
  assert.deepEqual(beacon.writes().map((c) => c.verb), ["loadouts.save", "loadouts.activate"]);
  assert.equal(beacon.state.activeLoadoutId, "lo_2");
  assert.deepEqual(result.operationIds, ["op_1"]);
});

test("settings are written before the loadout restart", async () => {
  const beacon = fakeBeacon();
  const config = doc({
    loadouts: {
      active: "survival",
      items: [{ name: "survival", description: null, worldName: "world", env: { TYPE: "PAPER", VERSION: "26.3" }, mods: [] }],
    },
    chat: { announcer: { enabled: false } },
  });
  await applyConfig(beacon.rpc, config);
  assert.deepEqual(beacon.writes().map((c) => c.verb), [
    "chat.announcer.set",
    "loadouts.save",
    "loadouts.activate",
  ]);
});

test("unknown active loadout and duplicate names fail the plan", async () => {
  const beacon = fakeBeacon();
  await assert.rejects(
    planConfig(beacon.rpc, doc({ loadouts: { active: "nope", items: [] } })),
    ConfigPlanError,
  );
  const item = { name: "a", description: null, worldName: "world", env: { TYPE: "PAPER", VERSION: "26.3" }, mods: [] };
  await assert.rejects(
    planConfig(beacon.rpc, doc({ loadouts: { items: [item, item] } })),
    /listed twice/,
  );
});

test("manage writes the lock list and records the source", async () => {
  const beacon = fakeBeacon();
  const config = doc({ map: {} }, { manage: ["map"] });
  const plan = await planConfig(beacon.rpc, config);
  assert.deepEqual(plan.manage, { from: [], to: ["map"] });
  assert.equal(plan.hasChanges, true);
  await applyConfig(beacon.rpc, config, { source: "https://github.com/me/infra" });
  assert.deepEqual(beacon.state.managed.sections, ["map"]);
  assert.equal(beacon.state.managed.source, "https://github.com/me/infra");
});

test("the lock list is only rewritten when it or its source changes", async () => {
  const beacon = fakeBeacon();
  const config = doc({ map: {} }, { manage: ["map"] });
  await applyConfig(beacon.rpc, config, { source: "repo" });
  const lockWrites = () => beacon.writes().filter((c) => c.verb === "config.managed.set").length;
  assert.equal(lockWrites(), 1);

  await applyConfig(beacon.rpc, config, { source: "repo" });
  await applyConfig(beacon.rpc, config);
  assert.equal(lockWrites(), 1);

  // A changed lock list without a source keeps the stored one.
  await applyConfig(beacon.rpc, doc({ map: {}, chat: {} }, { manage: ["map", "chat"] }));
  assert.equal(lockWrites(), 2);
  assert.equal(beacon.state.managed.source, "repo");
});

test("apply refuses when the beacon changed since the approved plan", async () => {
  const beacon = fakeBeacon();
  const config = doc({ backups: { schedule: { hourUtc: 6 } } });
  const plan = await planConfig(beacon.rpc, config);
  assert.match(plan.hash, /^[0-9a-f]{32}$/);
  assert.equal((await planConfig(beacon.rpc, config)).hash, plan.hash);

  beacon.state.schedule.hourUtc = 9;
  await assert.rejects(applyConfig(beacon.rpc, config, { planHash: plan.hash }), ConfigPlanChangedError);
  assert.equal(beacon.writes().length, 0);
});

test("a failed write reports the sections already applied", async () => {
  const beacon = fakeBeacon();
  const rpc: ConfigRpc = async (verb, args) => {
    if (verb === "map.applyConfig") throw new Error("vantage is busy");
    return beacon.rpc(verb, args);
  };
  const config = doc({ backups: { schedule: { hourUtc: 6 } }, map: { mapLivePlayers: false } });
  await assert.rejects(applyConfig(rpc, config), (err: unknown) => {
    assert.ok(err instanceof ConfigApplyError);
    assert.equal(err.section, "map");
    assert.deepEqual(err.applied, ["backups"]);
    assert.match(err.message, /Applying map failed: vantage is busy \(already applied: backups\)/);
    return true;
  });
});

test("a failed lock write still reports every section applied", async () => {
  const beacon = fakeBeacon();
  const rpc: ConfigRpc = async (verb, args) => {
    if (verb === "config.managed.set") throw new Error("database is locked");
    return beacon.rpc(verb, args);
  };
  await assert.rejects(applyConfig(rpc, doc({ map: { mapLivePlayers: false } }, { manage: ["map"] })), (err: unknown) => {
    assert.ok(err instanceof ConfigApplyError);
    assert.equal(err.section, "manage");
    assert.deepEqual(err.applied, ["map"]);
    assert.match(err.message, /^Locking the managed sections failed: database is locked \(already applied: map\)/);
    return true;
  });
});

test("a failed activation says the loadout was saved", async () => {
  const beacon = fakeBeacon();
  const rpc: ConfigRpc = async (verb, args) => {
    if (verb === "loadouts.activate") throw new Error("server is busy");
    return beacon.rpc(verb, args);
  };
  const config = doc({
    loadouts: {
      active: "survival",
      items: [
        {
          name: "survival",
          description: null,
          worldName: "world",
          env: { TYPE: "PAPER", VERSION: "26.3", DIFFICULTY: "hard" },
          mods: ["chunky"],
        },
      ],
    },
  });
  await assert.rejects(applyConfig(rpc, config), (err: unknown) => {
    assert.ok(err instanceof ConfigApplyError);
    assert.equal(err.section, "loadouts");
    assert.match(err.message, /saved the loadouts, but activating "survival" failed: server is busy/);
    return true;
  });
});

test("a managed section must be declared", () => {
  const parsed = parseBeaconConfig({ apiVersion: "beacon-mc.io/v1", kind: "Beacon", manage: ["map"], spec: {} });
  assert.equal(parsed.ok, false);
  assert.match(parsed.ok ? "" : parsed.issues.join(), /spec\.map is missing/);
});

test("unknown keys are rejected so typos never pass silently", () => {
  const parsed = parseBeaconConfig({ apiVersion: "beacon-mc.io/v1", kind: "Beacon", spec: { mpa: {} } });
  assert.equal(parsed.ok, false);
});

test("guards map write verbs to their section", () => {
  assert.equal(configSectionForCall("map.applyConfig", {}), "map");
  assert.equal(configSectionForCall("snapshot.schedule.set", {}), "backups");
  assert.equal(configSectionForCall("loadouts.activate", { id: "x" }), "loadouts");
  assert.equal(configSectionForCall("lifecycle.recreate", {}), null);
  assert.equal(configSectionForCall("lifecycle.recreate", { envOverrides: { MOTD: "x" } }), "loadouts");
  assert.equal(configSectionForCall("map.getConfig", {}), null);
});

test("the managed-section enum matches the section registry", () => {
  assert.deepEqual([...CONFIG_MANAGED_SECTIONS].sort(), [...CONFIG_SECTION_KEYS].sort());
  assert.deepEqual(Object.keys(CONFIG_SECTIONS).sort(), [...CONFIG_SECTION_KEYS].sort());
});

test("the committed JSON Schema is current (run `pnpm schema:generate`)", () => {
  const path = fileURLToPath(new URL("../../../../schemas/beacon.v1.json", import.meta.url));
  const committed = JSON.parse(readFileSync(path, "utf8"));
  assert.deepEqual(committed, beaconConfigJsonSchema());
});
