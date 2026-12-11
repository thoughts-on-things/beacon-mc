// Export, plan and apply a whole `beacon.yaml`.
//
// The beacon itself is the state: plan reads the live configuration through
// admin-rpc and diffs it against the file, apply writes through the same verbs.
// There is no state file, lock or backend to keep in sync.

import {
  CONFIG_API_VERSION,
  CONFIG_KIND,
  CONFIG_SECTION_KEYS,
  type BeaconConfig,
} from "./document.js";
import { createHash } from "node:crypto";

import { jsonEqual } from "./diff.js";
import {
  CONFIG_SECTIONS,
  type ConfigRpc,
  type ConfigSectionKey,
  type SectionPlan,
} from "./sections.js";

export type SectionPlanResult = SectionPlan & { section: ConfigSectionKey };

export type ConfigPlan = {
  sections: SectionPlanResult[];
  /** Change to the managed (locked) section list, or null when unchanged. */
  manage: { from: ConfigSectionKey[]; to: ConfigSectionKey[] } | null;
  hasChanges: boolean;
  restartsServer: boolean;
  /**
   * Fingerprint of the changes. Pass it back to apply so the beacon refuses
   * if anything moved since the plan someone approved.
   */
  hash: string;
};

export type ConfigApplyResult = {
  plan: ConfigPlan;
  /** Sections written, in order. */
  applied: ConfigSectionKey[];
  /** Recreate operations started by the apply, to follow to completion. */
  operationIds: string[];
  warnings: string[];
};

/** The beacon no longer matches the plan that was approved. */
export class ConfigPlanChangedError extends Error {
  constructor() {
    super("The beacon changed since this plan was made. Run plan again and review the new changes.");
  }
}

/**
 * A write failed part-way. `applied` lists the sections already written;
 * `section` is the one that failed, or "manage" for the lock list.
 */
export class ConfigApplyError extends Error {
  constructor(
    readonly section: ConfigSectionKey | "manage",
    readonly applied: ConfigSectionKey[],
    readonly operationIds: string[],
    override readonly cause: unknown,
  ) {
    super(
      `${section === "manage" ? "Locking the managed sections" : `Applying ${section}`} failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }` +
        (applied.length ? ` (already applied: ${applied.join(", ")})` : " (nothing was applied)"),
    );
  }
}

type AnySection = {
  read(rpc: ConfigRpc): Promise<unknown>;
  exportSpec(current: unknown): unknown;
  plan(desired: unknown, current: unknown): SectionPlan;
  apply(
    rpc: ConfigRpc,
    desired: unknown,
    current: unknown,
  ): Promise<{ operationId: string | null; warnings: string[] }>;
};

function sectionImpl(key: ConfigSectionKey): AnySection {
  return CONFIG_SECTIONS[key] as unknown as AnySection;
}

function declaredSections(config: BeaconConfig): ConfigSectionKey[] {
  return CONFIG_SECTION_KEYS.filter((key) => config.spec[key] !== undefined);
}

/** The beacon's current configuration as a complete document. */
export async function exportConfig(
  rpc: ConfigRpc,
  options: { sections?: readonly ConfigSectionKey[]; name?: string } = {},
): Promise<BeaconConfig> {
  const keys = options.sections?.length ? [...options.sections] : CONFIG_SECTION_KEYS;
  const [managed, ...values] = await Promise.all([
    rpc("config.managed.get", {}),
    ...keys.map((key) => sectionImpl(key).read(rpc)),
  ]);
  const spec: Record<string, unknown> = {};
  keys.forEach((key, i) => {
    spec[key] = sectionImpl(key).exportSpec(values[i]);
  });
  return {
    apiVersion: CONFIG_API_VERSION,
    kind: CONFIG_KIND,
    ...(options.name ? { metadata: { name: options.name } } : {}),
    manage: managed.sections.filter((key) => keys.includes(key)),
    spec: spec as BeaconConfig["spec"],
  };
}

async function readDeclared(rpc: ConfigRpc, config: BeaconConfig) {
  const keys = declaredSections(config);
  const [managed, ...values] = await Promise.all([
    rpc("config.managed.get", {}),
    ...keys.map((key) => sectionImpl(key).read(rpc)),
  ]);
  return { keys, managed: managed.sections, source: managed.source, current: values };
}

function buildPlan(
  config: BeaconConfig,
  keys: ConfigSectionKey[],
  managed: ConfigSectionKey[],
  current: unknown[],
): ConfigPlan {
  const sections = keys.map((key, i) => ({
    section: key,
    ...sectionImpl(key).plan(config.spec[key], current[i]),
  }));
  const wanted = config.manage ? [...config.manage].sort() : null;
  const manage =
    wanted && !jsonEqual(wanted, [...managed].sort()) ? { from: managed, to: wanted } : null;
  return {
    sections,
    manage,
    hasChanges: manage !== null || sections.some((s) => s.changes.length > 0 || s.restartsServer),
    restartsServer: sections.some((s) => s.restartsServer),
    hash: createHash("sha256")
      .update(JSON.stringify({ sections: sections.map(({ section, changes, restartsServer }) => ({ section, changes, restartsServer })), manage }))
      .digest("hex")
      .slice(0, 32),
  };
}

/** What applying the file would change, without changing anything. */
export async function planConfig(rpc: ConfigRpc, config: BeaconConfig): Promise<ConfigPlan> {
  const { keys, managed, current } = await readDeclared(rpc, config);
  return buildPlan(config, keys, managed, current);
}

/**
 * Apply the file. Settings sections are written first and the loadout (which
 * restarts the server) last, so a failed setting never strands a restart. The
 * managed list is written at the end, once everything it locks is in place.
 */
export async function applyConfig(
  rpc: ConfigRpc,
  config: BeaconConfig,
  options: { source?: string; planHash?: string } = {},
): Promise<ConfigApplyResult> {
  const { keys, managed, source, current } = await readDeclared(rpc, config);
  const plan = buildPlan(config, keys, managed, current);
  if (options.planHash && options.planHash !== plan.hash) throw new ConfigPlanChangedError();
  const applied: ConfigSectionKey[] = [];
  const operationIds: string[] = [];
  const warnings: string[] = [];

  const order = [...keys.entries()].sort(
    ([, a], [, b]) => Number(a === "loadouts") - Number(b === "loadouts"),
  );
  for (const [i, key] of order) {
    const sectionPlan = plan.sections[i]!;
    if (sectionPlan.changes.length === 0 && !sectionPlan.restartsServer) continue;
    try {
      const result = await sectionImpl(key).apply(rpc, config.spec[key], current[i]);
      if (result.operationId) operationIds.push(result.operationId);
      warnings.push(...result.warnings);
    } catch (err) {
      throw new ConfigApplyError(key, applied, operationIds, err);
    }
    applied.push(key);
  }

  // The lock list (and where the file lives) is written last, once everything
  // it locks is in place, and only when it changes: no audit row per CI run.
  if (config.manage) {
    const nextSource = options.source ?? source;
    if (plan.manage || nextSource !== source) {
      try {
        await rpc("config.managed.set", { sections: config.manage, source: nextSource });
      } catch (err) {
        throw new ConfigApplyError("manage", applied, operationIds, err);
      }
    }
  }

  return { plan, applied, operationIds, warnings };
}
