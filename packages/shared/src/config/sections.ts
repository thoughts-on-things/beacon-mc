// The sections a `beacon.yaml` can declare, and how each one is read,
// planned and applied.
//
// Every section is built from the admin-rpc verbs the dashboard already uses:
// its schema IS the write verb's input schema, export reads through the read
// verb, apply writes through the write verb. Nothing here talks to the
// database, so validation, audit, rate limits and the recreate pipeline are the
// exact ones a dashboard edit goes through. Adding a section means adding one
// entry to CONFIG_SECTIONS (and its guarded verbs), nothing else.

import { z } from "zod";

import { verbs, type VerbInput, type VerbName, type VerbOutput } from "../rpc/verbs.js";
import {
  computeApplyPlan,
  type Loadout,
} from "../loadouts.js";
import {
  parseServerModsSelection,
  serializeServerModsSelection,
} from "../server-mods-service.js";
import { diffValues, jsonEqual, mergeDefined, type ConfigChange } from "./diff.js";

/** Calls one admin-rpc verb as the config channel. */
export type ConfigRpc = <V extends VerbName>(
  verb: V,
  args: VerbInput<V>,
) => Promise<VerbOutput<V>>;

export type SectionPlan = {
  changes: ConfigChange[];
  /**
   * Settings the running server picks up when this apply restarts it, keyed
   * by setting (`MOTD`). Structured, not prose, so a client can hide values
   * that came from a secret reference.
   */
  server: ConfigChange[];
  /** Plain-language notes: what apply will also do, or leave alone. Never values. */
  notes: string[];
  /** True when applying restarts the Minecraft server. */
  restartsServer: boolean;
};

export type SectionApplyResult = {
  /** The recreate operation to follow, when the apply restarted the server. */
  operationId: string | null;
  warnings: string[];
};

/** A verb that a managed section locks, optionally only for some arguments. */
export type VerbGuard = {
  verb: VerbName;
  when?: (args: unknown) => boolean;
};

type Section<S extends z.ZodType, C> = {
  description: string;
  schema: S;
  guards: VerbGuard[];
  read(rpc: ConfigRpc): Promise<C>;
  exportSpec(current: C): z.input<S>;
  plan(desired: z.output<S>, current: C): SectionPlan;
  apply(rpc: ConfigRpc, desired: z.output<S>, current: C): Promise<SectionApplyResult>;
};

function section<S extends z.ZodType, C>(def: Section<S, C>): Section<S, C> {
  return def;
}

// ---------------------------------------------------------------------------
// Settings parts: one read verb + one write verb whose input is the full value.
// The spec is a partial of that value, merged over what the beacon has now.

type ObjectInput<V extends VerbName> = VerbInput<V> & Record<string, unknown>;

type SettingsPart<W extends VerbName, R extends VerbName> = {
  write: W;
  read: R;
  pick(output: VerbOutput<R>): ObjectInput<W>;
};

function writeShape<W extends VerbName>(write: W) {
  const schema = verbs[write].input;
  if (!(schema instanceof z.ZodObject)) {
    throw new Error(`${write} input is not an object schema`);
  }
  return schema as z.ZodObject;
}

/**
 * Strip `.default()` / `.prefault()` so a key left out of the file stays out
 * of the parsed spec (and keeps the beacon's value) instead of coming back as
 * the schema default. Descriptions on the wrapper are carried over.
 */
function withoutDefault(schema: z.ZodType): z.ZodType {
  let inner: z.ZodType = schema;
  while (inner instanceof z.ZodDefault || inner instanceof z.ZodPrefault) {
    inner = inner.unwrap() as z.ZodType;
  }
  if (inner === schema) return schema;
  const meta = schema.meta();
  return meta ? inner.meta(meta) : inner;
}

/** The write verb's input as a spec: every key optional, none defaulted. */
function partSchema<W extends VerbName>(write: W) {
  const base = writeShape(write);
  const shape = Object.fromEntries(
    Object.entries(base.shape).map(([key, field]) => [key, withoutDefault(field as z.ZodType)]),
  );
  return z.strictObject(shape).partial();
}

/** Keep only the keys the write verb accepts (read outputs carry extras). */
function pickInputKeys<W extends VerbName>(write: W, value: object): ObjectInput<W> {
  const keys = Object.keys(writeShape(write).shape);
  const source = value as Record<string, unknown>;
  return Object.fromEntries(
    keys.filter((key) => key in source).map((key) => [key, source[key]]),
  ) as ObjectInput<W>;
}

async function readPart<W extends VerbName, R extends VerbName>(
  rpc: ConfigRpc,
  part: SettingsPart<W, R>,
): Promise<ObjectInput<W>> {
  const output = await rpc(part.read, {} as VerbInput<R>);
  return part.pick(output);
}

async function writePart<W extends VerbName>(
  rpc: ConfigRpc,
  write: W,
  current: ObjectInput<W>,
  patch: Partial<ObjectInput<W>> | undefined,
): Promise<boolean> {
  const next = mergeDefined(current, patch);
  if (jsonEqual(current, next)) return false;
  await rpc(write, writeShape(write).parse(next) as VerbInput<W>);
  return true;
}

/** A section backed by a single settings part. */
function settingsSection<W extends VerbName, R extends VerbName>(opts: {
  description: string;
  part: SettingsPart<W, R>;
}) {
  const { part } = opts;
  return section({
    description: opts.description,
    schema: partSchema(part.write),
    guards: [{ verb: part.write }],
    read: (rpc) => readPart(rpc, part),
    exportSpec: (current) => current,
    plan: (desired, current) => ({
      changes: diffValues(current, mergeDefined(current, desired as Partial<ObjectInput<W>>)),
      server: [],
      notes: [],
      restartsServer: false,
    }),
    apply: async (rpc, desired, current) => {
      await writePart(rpc, part.write, current, desired as Partial<ObjectInput<W>>);
      return { operationId: null, warnings: [] };
    },
  });
}

/** A section made of named settings parts, e.g. backups.schedule + .announce. */
function compositeSection<P extends Record<string, SettingsPart<VerbName, VerbName>>>(opts: {
  description: string;
  parts: P;
}) {
  const entries = Object.entries(opts.parts);
  const shape = Object.fromEntries(
    entries.map(([name, part]) => [name, partSchema(part.write).optional()]),
  );
  type Current = Record<string, Record<string, unknown>>;
  type Desired = Record<string, Record<string, unknown> | undefined>;
  return section({
    description: opts.description,
    schema: z.strictObject(shape),
    guards: entries.map(([, part]) => ({ verb: part.write })),
    read: async (rpc): Promise<Current> => {
      const values = await Promise.all(entries.map(([, part]) => readPart(rpc, part)));
      return Object.fromEntries(
        entries.map(([name], i) => [name, values[i] as Record<string, unknown>]),
      );
    },
    exportSpec: (current: Current) => current,
    plan: (desired: Desired, current: Current) => ({
      changes: entries.flatMap(([name]) =>
        diffValues(current[name], mergeDefined(current[name]!, desired[name]), name),
      ),
      server: [],
      notes: [],
      restartsServer: false,
    }),
    apply: async (rpc, desired: Desired, current: Current) => {
      for (const [name, part] of entries) {
        await writePart(rpc, part.write, current[name]!, desired[name]);
      }
      return { operationId: null, warnings: [] };
    },
  });
}

// ---------------------------------------------------------------------------
// Loadouts: the server definition (loader, version, settings, mods, client
// pack). Saved by name, then the active one is applied through the same
// backup + recreate operation as the dashboard's Apply.

const loadoutSaveInput = verbs["loadouts.save"].input;

const loadoutSpecSchema = loadoutSaveInput
  .omit({ id: true, modsEnv: true })
  .extend({
    mods: z
      .array(z.string().min(1).max(200))
      .max(500)
      .default([])
      .describe(
        "Server mods as `[provider:]slug[:versionId]`. Bare slugs are Modrinth, e.g. `chunky` or `curseforge:jei:5101366`.",
      ),
  });

type LoadoutSpec = z.output<typeof loadoutSpecSchema>;
type LoadoutsState = VerbOutput<"loadouts.list">;
type WireLoadout = LoadoutsState["loadouts"][number];

const loadoutsSpecSchema = z.strictObject({
  active: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe("Name of the loadout the server runs. Changing it, or editing that loadout, restarts the server."),
  items: z
    .array(loadoutSpecSchema)
    .max(100)
    .default([])
    .describe("Loadouts by name. Loadouts not listed here are left as they are."),
});

// The optional client-pack fields: absent in the spec means "leave the saved
// value alone", matching loadouts.save.
const OPTIONAL_LOADOUT_FIELDS = [
  "modConfig",
  "clientMods",
  "clientLoader",
  "clientLoaderVersion",
  "shared",
  "clientPackName",
  "clientPackSummary",
] as const;

export function canonicalModsEnv(mods: readonly string[]): string {
  return serializeServerModsSelection(parseServerModsSelection(mods.join(",")));
}

function modsList(modsEnv: string): string[] {
  const canonical = serializeServerModsSelection(parseServerModsSelection(modsEnv));
  return canonical ? canonical.split(",") : [];
}

function exportLoadout(loadout: WireLoadout): z.input<typeof loadoutSpecSchema> {
  return {
    name: loadout.name,
    description: loadout.description,
    worldName: loadout.worldName,
    env: loadout.env,
    mods: modsList(loadout.modsEnv),
    modConfig: loadout.modConfig,
    clientMods: loadout.clientMods,
    clientLoader: loadout.clientLoader as LoadoutSpec["clientLoader"],
    clientLoaderVersion: loadout.clientLoaderVersion,
    shared: loadout.shared,
    clientPackName: loadout.clientPackName,
    clientPackSummary: loadout.clientPackSummary,
  };
}

/** The comparable shape of a loadout: what a save would store. */
function comparableLoadout(spec: LoadoutSpec, existing: WireLoadout | undefined) {
  const base = {
    description: spec.description,
    worldName: spec.worldName,
    env: spec.env,
    mods: modsList(canonicalModsEnv(spec.mods)),
  } as Record<string, unknown>;
  for (const field of OPTIONAL_LOADOUT_FIELDS) {
    base[field] = spec[field] ?? (existing ? existing[field] : undefined);
  }
  return base;
}

function comparableExisting(loadout: WireLoadout) {
  const out = {
    description: loadout.description,
    worldName: loadout.worldName,
    env: loadout.env,
    mods: modsList(loadout.modsEnv),
  } as Record<string, unknown>;
  for (const field of OPTIONAL_LOADOUT_FIELDS) out[field] = loadout[field];
  return out;
}

function findByName(state: LoadoutsState, name: string): WireLoadout | undefined {
  return state.loadouts.find((l) => l.name === name);
}

function duplicateNames(state: LoadoutsState): string[] {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const l of state.loadouts) {
    if (seen.has(l.name)) dupes.add(l.name);
    seen.add(l.name);
  }
  return [...dupes];
}

type LoadoutsPlan = SectionPlan & {
  saves: { spec: LoadoutSpec; existing: WireLoadout | undefined }[];
  activateName: string | null;
};

function planLoadouts(
  desired: z.output<typeof loadoutsSpecSchema>,
  state: LoadoutsState,
): LoadoutsPlan {
  const changes: ConfigChange[] = [];
  const server: ConfigChange[] = [];
  const notes: string[] = [];
  const saves: LoadoutsPlan["saves"] = [];

  const dupes = duplicateNames(state);
  const specNames = new Set<string>();
  for (const spec of desired.items) {
    if (specNames.has(spec.name)) {
      throw new ConfigPlanError(`loadouts.items: "${spec.name}" is listed twice`);
    }
    specNames.add(spec.name);
    if (dupes.includes(spec.name)) {
      throw new ConfigPlanError(
        `The beacon has more than one loadout named "${spec.name}". Rename one in the dashboard first.`,
      );
    }
    const existing = findByName(state, spec.name);
    const path = `items.${spec.name}`;
    if (!existing) {
      changes.push({ path, from: undefined, to: "created" });
      saves.push({ spec, existing });
      continue;
    }
    const fieldChanges = diffValues(
      comparableExisting(existing),
      comparableLoadout(spec, existing),
      path,
    );
    if (fieldChanges.length > 0) {
      changes.push(...fieldChanges);
      saves.push({ spec, existing });
    }
  }

  for (const loadout of state.loadouts) {
    if (!specNames.has(loadout.name)) {
      notes.push(`Loadout "${loadout.name}" is not in the file and stays as it is.`);
    }
  }

  const activeId = state.activeLoadoutId;
  const activeNow = state.loadouts.find((l) => l.id === activeId)?.name ?? null;
  const activeName = desired.active ?? activeNow;
  if (desired.active && !specNames.has(desired.active) && !findByName(state, desired.active)) {
    throw new ConfigPlanError(`loadouts.active: no loadout named "${desired.active}"`);
  }
  if (desired.active && desired.active !== activeNow) {
    changes.push({ path: "active", from: activeNow ?? undefined, to: desired.active });
  }

  // Would applying change what the server runs? Same plan function the
  // dashboard's save bar uses, against the loadout as it will be saved.
  let activateName: string | null = null;
  if (activeName) {
    const spec = desired.items.find((s) => s.name === activeName);
    const existing = findByName(state, activeName);
    const target = spec
      ? {
          env: spec.env,
          worldName: spec.worldName,
          modsEnv: canonicalModsEnv(spec.mods),
          modConfig: (spec.modConfig ?? existing?.modConfig ?? []) as Loadout["modConfig"],
        }
      : existing;
    if (target) {
      const envPlan = computeApplyPlan(
        target,
        state.current.managedEnv,
        state.current.containerAvailable ? state.current.liveEnv : state.current.managedEnv,
        state.current.appliedModConfig,
      );
      if (envPlan.length > 0 || activeName !== activeNow) {
        activateName = activeName;
        for (const entry of envPlan) {
          server.push({
            path: entry.key,
            from: entry.action === "set" ? undefined : entry.from,
            to: entry.action === "remove" ? undefined : entry.to,
          });
        }
      }
    }
  }
  if (activateName) {
    notes.push(
      `Applies loadout "${activateName}": takes a backup, then restarts the Minecraft server.`,
    );
  }

  return { changes, server, notes, restartsServer: activateName !== null, saves, activateName };
}

const loadoutsSection = section({
  description:
    "Loadouts: the server definition (loader and version in env.TYPE/env.VERSION, settings, mods, client pack) and which one runs.",
  schema: loadoutsSpecSchema,
  guards: [
    { verb: "loadouts.save" },
    { verb: "loadouts.saveCurrent" },
    { verb: "loadouts.copy" },
    { verb: "loadouts.delete" },
    { verb: "loadouts.activate" },
    { verb: "mods.apply" },
    { verb: "loader.switch" },
    { verb: "voice.apply" },
    { verb: "voice.configure" },
    { verb: "bedrock.apply" },
    { verb: "worlds.activate" },
    // Toggling spark on a mod loader adds or removes the mod in the active loadout.
    { verb: "spark.setEnabled" },
    // A plain restart is fine; a recreate that edits settings writes them
    // through to the active loadout.
    {
      verb: "lifecycle.recreate",
      when: (args) => {
        const overrides = (args as { envOverrides?: Record<string, string> }).envOverrides;
        return overrides !== undefined && Object.keys(overrides).length > 0;
      },
    },
  ],
  read: (rpc) => rpc("loadouts.list", {}),
  exportSpec: (state) => ({
    active: state.loadouts.find((l) => l.id === state.activeLoadoutId)?.name,
    items: state.loadouts.map(exportLoadout),
  }),
  plan: (desired, state) => {
    const { changes, server, notes, restartsServer } = planLoadouts(desired, state);
    return { changes, server, notes, restartsServer };
  },
  apply: async (rpc, desired, state) => {
    const plan = planLoadouts(desired, state);
    const warnings: string[] = [];
    const idsByName = new Map(state.loadouts.map((l) => [l.name, l.id]));
    for (const { spec, existing } of plan.saves) {
      const { mods, ...rest } = spec;
      const saved = await rpc("loadouts.save", {
        ...rest,
        ...(existing ? { id: existing.id } : {}),
        modsEnv: canonicalModsEnv(mods),
      });
      idsByName.set(spec.name, saved.loadout.id);
      warnings.push(...saved.warnings);
    }
    let operationId: string | null = null;
    if (plan.activateName) {
      const id = idsByName.get(plan.activateName);
      if (!id) throw new ConfigPlanError(`loadouts.active: no loadout named "${plan.activateName}"`);
      try {
        const activated = await rpc("loadouts.activate", { id, reason: "beacon.yaml apply" });
        operationId = activated.operationId;
      } catch (err) {
        // The saves above stuck; say so, so nobody thinks nothing happened.
        throw new Error(
          `${plan.saves.length ? "saved the loadouts, but " : ""}activating "${plan.activateName}" failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
          { cause: err },
        );
      }
    }
    return { operationId, warnings };
  },
});

// ---------------------------------------------------------------------------

export class ConfigPlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigPlanError";
  }
}

export const CONFIG_SECTIONS = {
  loadouts: loadoutsSection,
  backups: compositeSection({
    description:
      "Automatic backups: schedule and retention, in-game announcements, and what a snapshot captures. Remotes and their credentials stay in the dashboard.",
    parts: {
      schedule: {
        write: "snapshot.schedule.set",
        read: "snapshot.schedule.get",
        pick: (out: VerbOutput<"snapshot.schedule.get">) => out.schedule,
      } as SettingsPart<VerbName, VerbName>,
      announce: {
        write: "snapshot.announce.set",
        read: "snapshot.announce.get",
        pick: (out: VerbOutput<"snapshot.announce.get">) => out,
      } as SettingsPart<VerbName, VerbName>,
      capture: {
        write: "snapshot.capture.set",
        read: "snapshot.capture.get",
        pick: (out: VerbOutput<"snapshot.capture.get">) =>
          pickInputKeys("snapshot.capture.set", out),
      } as SettingsPart<VerbName, VerbName>,
    },
  }),
  map: settingsSection({
    description: "The live map: serving mode, dimensions, players, render quality and the Vantage release channel.",
    part: {
      write: "map.applyConfig",
      read: "map.getConfig",
      pick: (out) => pickInputKeys("map.applyConfig", out),
    },
  }),
  chat: compositeSection({
    description: "Chat features: the periodic in-game announcer.",
    parts: {
      announcer: {
        write: "chat.announcer.set",
        read: "chat.announcer.get",
        pick: (out: VerbOutput<"chat.announcer.get">) => out,
      } as SettingsPart<VerbName, VerbName>,
    },
  }),
} as const;

export type ConfigSectionKey = keyof typeof CONFIG_SECTIONS;
