// `beacon config`: manage a beacon from a `beacon.yaml` file.
//
// The CLI is a thin client. Validation uses the same schema the server does
// (@beacon/shared/config); plan and apply run on the beacon, which is the
// state, through its token-authenticated HTTP API.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseDocument, stringify } from "yaml";
import {
  CONFIG_SCHEMA_URL,
  beaconConfigJsonSchema,
  parseBeaconConfig,
  type BeaconConfig,
  type ConfigApplyResult,
  type ConfigChange,
  type ConfigPlan,
} from "@beacon/shared/config";
import { ansi } from "./ansi.js";

export const DEFAULT_CONFIG_FILE = "beacon.yaml";
export const SCHEMA_COMMENT = `yaml-language-server: $schema=${CONFIG_SCHEMA_URL}`;

// ---------------------------------------------------------------------------
// References: ${env:NAME}, ${file:path}, and any resolver registered later.

/** Turns the text after `${scheme:` into a value. */
export type ReferenceResolver = (ref: string, ctx: { baseDir: string }) => Promise<string>;

const resolvers = new Map<string, ReferenceResolver>([
  [
    "env",
    async (name) => {
      const value = process.env[name];
      if (value === undefined) throw new Error(`environment variable ${name} is not set`);
      return value;
    },
  ],
  [
    "file",
    async (file, { baseDir }) => {
      const text = await readFile(path.resolve(baseDir, file), "utf8");
      return text.replace(/\r?\n$/, "");
    },
  ],
]);

/**
 * Add a `${scheme:...}` reference type, e.g. a secret manager. Built-ins are
 * `env` and `file`; registering one of those names replaces it.
 */
export function registerReferenceResolver(scheme: string, resolver: ReferenceResolver): void {
  if (!/^[a-z][a-z0-9+.-]*$/.test(scheme)) throw new Error(`invalid reference scheme: ${scheme}`);
  resolvers.set(scheme, resolver);
}

// `$${...}` is a literal `${...}`.
const REFERENCE_RE = /\$(\$?)\{([a-z][a-z0-9+.-]*):([^}]*)\}/g;

/** A value in the file that came (at least partly) from a reference. */
export type ReferencedValue = { path: (string | number)[]; refs: string[] };

/**
 * Resolve references in every string value of a decoded document. Only values
 * are touched, never keys, so a reference can't change the document's shape.
 * Each resolved value's path is pushed to `found`, so output can hide it.
 */
export async function resolveReferences(
  value: unknown,
  ctx: { baseDir: string },
  path: (string | number)[] = [],
  found: ReferencedValue[] = [],
): Promise<unknown> {
  const at = () => formatPath(path) || "value";
  if (typeof value === "string") {
    let out = "";
    let last = 0;
    const refs: string[] = [];
    for (const match of value.matchAll(REFERENCE_RE)) {
      const [whole, escape, scheme, ref] = match as unknown as [string, string, string, string];
      out += value.slice(last, match.index);
      last = match.index! + whole.length;
      if (escape) {
        out += whole.slice(1);
        continue;
      }
      const resolver = resolvers.get(scheme);
      if (!resolver) {
        throw new Error(`${at()}: unknown reference \${${scheme}:...} (known: ${[...resolvers.keys()].join(", ")})`);
      }
      try {
        out += await resolver(ref.trim(), ctx);
      } catch (err) {
        throw new Error(`${at()}: \${${scheme}:${ref}}: ${err instanceof Error ? err.message : String(err)}`);
      }
      refs.push(`\${${scheme}:${ref.trim()}}`);
    }
    if (refs.length > 0) found.push({ path, refs });
    return out + value.slice(last);
  }
  if (Array.isArray(value)) {
    return Promise.all(value.map((item, i) => resolveReferences(item, ctx, [...path, i], found)));
  }
  if (value && typeof value === "object") {
    const entries = await Promise.all(
      Object.entries(value).map(
        async ([key, item]) => [key, await resolveReferences(item, ctx, [...path, key], found)] as const,
      ),
    );
    return Object.fromEntries(entries);
  }
  return value;
}

function formatPath(path: readonly (string | number)[]): string {
  return path.map((p, i) => (typeof p === "number" ? `[${p}]` : i === 0 ? p : `.${p}`)).join("");
}

const LITERAL_REFERENCE_RE = /\$(?=\{[a-z][a-z0-9+.-]*:)/g;

/** Write every literal `${scheme:` as `$${scheme:`, so it survives the next load. */
export function escapeReferences(value: unknown): unknown {
  if (typeof value === "string") return value.replace(LITERAL_REFERENCE_RE, () => "$$");
  if (Array.isArray(value)) return value.map(escapeReferences);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, escapeReferences(v)]));
  }
  return value;
}

// ---------------------------------------------------------------------------
// Reading and writing the file.

export class ConfigFileError extends Error {
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

export type LoadedConfig = { config: BeaconConfig; referenced: ReferencedValue[] };

/** Read, resolve and validate a beacon.yaml (or JSON) file. */
export async function loadConfigFile(file: string): Promise<LoadedConfig> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ConfigFileError(`${file} not found. Run \`beacon config export\` to create it from your beacon.`);
    }
    throw err;
  }
  const doc = parseDocument(text, { prettyErrors: true });
  if (doc.errors.length > 0) {
    throw new ConfigFileError(`${file} is not valid YAML`, doc.errors.map((e) => e.message));
  }
  const referenced: ReferencedValue[] = [];
  const resolved = await resolveReferences(
    doc.toJS(),
    { baseDir: path.dirname(path.resolve(file)) },
    [],
    referenced,
  ).catch(
    (err: unknown) => {
      throw new ConfigFileError(`${file}: could not resolve a reference`, [
        err instanceof Error ? err.message : String(err),
      ]);
    },
  );
  const parsed = parseBeaconConfig(resolved);
  if (!parsed.ok) throw new ConfigFileError(`${file} is not a valid beacon.yaml`, parsed.issues);
  return { config: parsed.config, referenced };
}

/** Serialize a document as beacon.yaml, with the editor schema hint on top. */
export function formatConfigYaml(config: BeaconConfig): string {
  return `# ${SCHEMA_COMMENT}\n${stringify(escapeReferences(config), { lineWidth: 0 })}`;
}

export function configJsonSchemaText(): string {
  return `${JSON.stringify(beaconConfigJsonSchema(), null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// The beacon's config API.

export type ConfigTarget = { url: string; token: string };

export class ConfigApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly issues: string[] = [],
    /** Sections a failed apply had already written. */
    readonly applied: string[] = [],
  ) {
    super(message);
  }
}

type Operation = {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed" | "canceled";
  phase: string | null;
  errorMessage: string | null;
};
type OperationLog = { seq: number; level: "info" | "warn" | "error"; message: string };

export type ConfigClient = ReturnType<typeof createConfigClient>;

export function createConfigClient(target: ConfigTarget, fetchImpl: typeof fetch = fetch) {
  const base = target.url.replace(/\/+$/, "");

  async function call<T>(method: "GET" | "POST", route: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(`${base}/api/v1${route}`, {
        method,
        headers: {
          authorization: `Bearer ${target.token}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      throw new ConfigApiError(`could not reach ${base}: ${err instanceof Error ? err.message : String(err)}`, 0);
    }
    const payload = (await res.json().catch(() => null)) as
      | (T & { error?: { message?: string; issues?: string[]; applied?: string[] } })
      | null;
    if (!res.ok || !payload) {
      const message =
        payload?.error?.message ??
        (res.status === 404
          ? `${base} has no config API. Upgrade the beacon to a release with config as code.`
          : `${method} ${route} failed with HTTP ${res.status}`);
      throw new ConfigApiError(message, res.status, payload?.error?.issues ?? [], payload?.error?.applied ?? []);
    }
    return payload;
  }

  return {
    async export(sections: readonly string[] = []): Promise<BeaconConfig> {
      const query = sections.length > 0 ? `?sections=${encodeURIComponent(sections.join(","))}` : "";
      return (await call<{ config: BeaconConfig }>("GET", `/config${query}`)).config;
    },
    async plan(config: BeaconConfig): Promise<ConfigPlan> {
      return (await call<{ plan: ConfigPlan }>("POST", "/config/plan", { config })).plan;
    },
    /** Apply; with `planHash` the beacon refuses if it changed since that plan. */
    apply(config: BeaconConfig, options: { source?: string; planHash?: string } = {}): Promise<ConfigApplyResult> {
      return call<ConfigApplyResult>("POST", "/config/apply", { config, ...options });
    },
    operation(id: string, since?: number) {
      const query = since === undefined ? "" : `?since=${since}`;
      return call<{ operation: Operation; log: OperationLog[] }>(
        "GET",
        `/operations/${encodeURIComponent(id)}${query}`,
      );
    },
  };
}

const TERMINAL = new Set(["succeeded", "failed", "canceled"]);

/** Follow an operation to the end, printing its log. Resolves to its status. */
export async function waitForOperation(
  client: ConfigClient,
  id: string,
  options: { intervalMs?: number; timeoutMs?: number; log?: (line: string) => void } = {},
): Promise<Operation> {
  const { intervalMs = 2000, timeoutMs = 15 * 60_000, log = console.log } = options;
  const deadline = Date.now() + timeoutMs;
  let since: number | undefined;
  for (;;) {
    const { operation, log: entries } = await client.operation(id, since);
    for (const entry of entries) {
      const line = `  ${entry.message}`;
      log(entry.level === "error" ? ansi.red(line) : entry.level === "warn" ? ansi.yellow(line) : ansi.dim(line));
      since = Math.max(since ?? 0, entry.seq);
    }
    if (TERMINAL.has(operation.status)) return operation;
    if (Date.now() > deadline) throw new Error(`operation ${id} still ${operation.status} after ${timeoutMs / 1000}s`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

// ---------------------------------------------------------------------------
// Output.

/** A plan value that came from a reference, shown by name instead of value. */
export class Masked {
  constructor(readonly label: string) {}
  toJSON(): string {
    return this.label;
  }
}

// A file path (`["spec", "loadouts", "items", 0, "env", "X"]`) as the plan
// names it (`loadouts`, `items.<name>.env.X`).
function planPath(config: BeaconConfig, path: readonly (string | number)[]) {
  const [, section, ...rest] = path;
  if (typeof section !== "string") return null;
  if (section === "loadouts" && rest[0] === "items" && typeof rest[1] === "number") {
    const items = (config.spec.loadouts as { items?: { name: string }[] } | undefined)?.items;
    const name = items?.[rest[1]]?.name;
    if (!name) return null;
    rest.splice(0, 2, "items", name);
  }
  const keys: string[] = [];
  for (const key of rest) {
    if (typeof key === "number") break; // arrays are diffed whole
    keys.push(key);
  }
  return { section, path: keys.join(".") };
}

function overlaps(a: string, b: string) {
  return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
}

function mask(change: ConfigChange, label: string): ConfigChange {
  return {
    ...change,
    from: change.from === undefined ? undefined : new Masked("(hidden)"),
    to: change.to === undefined ? undefined : new Masked(`(from ${label})`),
  };
}

/**
 * Hide every change that touches a value from a reference: the new value is
 * shown as the reference (`${env:TOKEN}`) and the beacon's current value as
 * hidden, so a plan posted to a pull request never prints a secret. That
 * covers the server settings a loadout restart applies (`env.<KEY>` of a
 * loadout), which the plan lists by key.
 */
export function maskReferencedValues(
  plan: ConfigPlan,
  config: BeaconConfig,
  referenced: readonly ReferencedValue[],
): ConfigPlan {
  const targets = referenced.flatMap((r) => {
    const target = planPath(config, r.path);
    return target ? [{ ...target, label: r.refs.join(" ") }] : [];
  });
  if (targets.length === 0) return plan;
  return {
    ...plan,
    sections: plan.sections.map((section) => {
      const own = targets.filter((t) => t.section === section.section);
      const label = (hits: typeof own) => hits.map((h) => h.label).join(" ");
      return {
        ...section,
        changes: section.changes.map((change) => {
          const hits = own.filter((t) => overlaps(t.path, change.path));
          return hits.length ? mask(change, label(hits)) : change;
        }),
        server: (section.server ?? []).map((change) => {
          // Over-hides on purpose: the key is masked if any loadout sets it
          // from a reference, without working out which one is active.
          const hits = own.filter((t) => /^items\..+\.env\./.test(t.path) && t.path.endsWith(`.env.${change.path}`));
          return hits.length ? mask(change, label(hits)) : change;
        }),
      };
    }),
  };
}

function show(value: unknown): string {
  if (value === undefined) return "(unset)";
  if (value instanceof Masked) return value.label;
  const text = JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

function describeServerChange(change: ConfigChange): string {
  if (change.from === undefined) return `${change.path} set to ${show(change.to)}`;
  if (change.to === undefined) return `${change.path} removed (was ${show(change.from)})`;
  return `${change.path} ${show(change.from)} → ${show(change.to)}`;
}

function renderChange(change: ConfigChange): string {
  if (change.from === undefined) return ansi.green(`  + ${change.path} = ${show(change.to)}`);
  if (change.to === undefined) return ansi.red(`  - ${change.path}`);
  return ansi.yellow(`  ~ ${change.path}: ${show(change.from)} → ${show(change.to)}`);
}

/** A plan as text, Terraform style: one block per section that changes. */
export function renderPlan(plan: ConfigPlan): string {
  const lines: string[] = [];
  for (const section of plan.sections) {
    if (section.changes.length === 0 && section.notes.length === 0 && !section.restartsServer) continue;
    lines.push(ansi.bold(section.section));
    for (const change of section.changes) lines.push(renderChange(change));
    for (const change of section.server ?? []) lines.push(ansi.dim(`  · Server: ${describeServerChange(change)}`));
    for (const note of section.notes) lines.push(ansi.dim(`  · ${note}`));
    lines.push("");
  }
  if (plan.manage) {
    lines.push(ansi.bold("managed sections"));
    lines.push(ansi.yellow(`  ~ ${show(plan.manage.from)} → ${show(plan.manage.to)}`));
    lines.push("");
  }
  if (!plan.hasChanges) {
    lines.push(ansi.green("No changes. The beacon matches the file."));
  } else {
    const count = plan.sections.reduce((n, s) => n + s.changes.length, 0);
    const touched = plan.sections.filter((s) => s.changes.length > 0 || s.restartsServer).length;
    lines.push(
      `Plan: ${count} change${count === 1 ? "" : "s"} in ${touched} section${touched === 1 ? "" : "s"}.` +
        (plan.restartsServer ? ansi.yellow(" Applying restarts the Minecraft server (after a backup).") : ""),
    );
  }
  return lines.join("\n");
}

/** Plan as Markdown, for a pull request comment or job summary. */
export function renderPlanMarkdown(plan: ConfigPlan): string {
  if (!plan.hasChanges) return "**No changes.** The beacon matches `beacon.yaml`.";
  const body: string[] = [];
  for (const section of plan.sections) {
    if (section.changes.length === 0 && section.notes.length === 0) continue;
    body.push(`# ${section.section}`);
    for (const c of section.changes) {
      if (c.from === undefined) body.push(`+ ${c.path} = ${show(c.to)}`);
      else if (c.to === undefined) body.push(`- ${c.path}`);
      else body.push(`! ${c.path}: ${show(c.from)} → ${show(c.to)}`);
    }
    for (const change of section.server ?? []) body.push(`# Server: ${describeServerChange(change)}`);
    for (const note of section.notes) body.push(`# ${note}`);
  }
  if (plan.manage) body.push("# managed sections", `! ${show(plan.manage.from)} → ${show(plan.manage.to)}`);
  // A fence longer than any backtick run in the values, so none can close it.
  const longest = Math.max(2, ...[...body.join("\n").matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  const lines = [`${fence}diff`, ...body, fence];
  if (plan.restartsServer) lines.push("", "⚠️ Applying restarts the Minecraft server (after a backup).");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Target and source resolution.

/**
 * Where to send requests: --url, then BEACON_URL, then PUBLIC_APP_URL from the
 * beacon's .env (so `beacon config plan` on the host needs no flags). The
 * token only comes from BEACON_API_TOKEN or --token.
 */
export function resolveTarget(input: {
  url?: string;
  token?: string;
  env: NodeJS.ProcessEnv;
  projectEnv?: Map<string, string>;
}): ConfigTarget {
  const url = input.url?.trim() || input.env.BEACON_URL?.trim() || input.projectEnv?.get("PUBLIC_APP_URL")?.trim();
  if (!url) {
    throw new ConfigFileError(
      "No beacon URL. Pass --url or set BEACON_URL (on the beacon's host, PUBLIC_APP_URL from .env is used).",
    );
  }
  if (!/^https?:\/\//i.test(url)) throw new ConfigFileError(`Beacon URL must start with http:// or https://: ${url}`);
  const token = input.token?.trim() || input.env.BEACON_API_TOKEN?.trim();
  if (!token) {
    throw new ConfigFileError(
      "No API token. Set BEACON_API_TOKEN to a token from Admin → Config as code.",
    );
  }
  return { url, token };
}

/**
 * Where the file lives, shown beside managed sections in the dashboard: the
 * repository and path in GitHub Actions or GitLab CI, else the file path.
 */
export function defaultSource(file: string, env: NodeJS.ProcessEnv, cwd = process.cwd()): string {
  const rel = path.relative(cwd, path.resolve(cwd, file)).split(path.sep).join("/");
  if (env.GITHUB_REPOSITORY) {
    const server = env.GITHUB_SERVER_URL || "https://github.com";
    const ref = env.GITHUB_REF_NAME ? `/blob/${env.GITHUB_REF_NAME}` : "";
    return `${server}/${env.GITHUB_REPOSITORY}${ref}/${rel}`;
  }
  if (env.CI_PROJECT_URL) return `${env.CI_PROJECT_URL}/-/blob/${env.CI_COMMIT_REF_NAME ?? "main"}/${rel}`;
  return rel;
}

export async function writeConfigFile(file: string, config: BeaconConfig): Promise<void> {
  await writeFile(file, formatConfigYaml(config), "utf8");
}
