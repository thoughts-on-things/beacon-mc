import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConfigPlan } from "@beacon/shared/config";
import { setColorEnabled } from "./ansi.js";
import {
  ConfigApiError,
  ConfigFileError,
  SCHEMA_COMMENT,
  createConfigClient,
  defaultSource,
  formatConfigYaml,
  loadConfigFile,
  escapeReferences,
  maskReferencedValues,
  registerReferenceResolver,
  renderPlan,
  renderPlanMarkdown,
  resolveReferences,
  resolveTarget,
  waitForOperation,
} from "./config-as-code.js";
import { main } from "./cli.js";

setColorEnabled(false);

const HEADER = "apiVersion: beacon-mc.io/v1\nkind: Beacon\n";

async function tempFile(name: string, text: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "beacon-config-"));
  const file = join(dir, name);
  await writeFile(file, text, "utf8");
  return file;
}

test("loadConfigFile parses and validates a beacon.yaml", async () => {
  const file = await tempFile(
    "beacon.yaml",
    `${HEADER}manage: [chat]\nspec:\n  chat:\n    announcer:\n      enabled: true\n`,
  );
  const { config } = await loadConfigFile(file);
  assert.deepEqual(config.manage, ["chat"]);
  assert.equal((config.spec.chat as { announcer: { enabled: boolean } }).announcer.enabled, true);
});

test("loadConfigFile reports every schema issue with its path", async () => {
  const file = await tempFile("beacon.yaml", `${HEADER}manage: [map]\nspec:\n  nope: {}\n`);
  await assert.rejects(loadConfigFile(file), (err: unknown) => {
    assert.ok(err instanceof ConfigFileError);
    assert.match(err.message, /not a valid beacon.yaml/);
    assert.ok(err.issues.some((issue) => issue.includes("nope")));
    assert.ok(err.issues.some((issue) => issue.includes('"map" is managed but spec.map is missing')));
    return true;
  });
});

test("loadConfigFile points a missing file at export", async () => {
  await assert.rejects(loadConfigFile(join(tmpdir(), "does-not-exist", "beacon.yaml")), /beacon config export/);
});

test("references resolve env and file values, and $${} stays literal", async () => {
  const dir = await mkdtemp(join(tmpdir(), "beacon-ref-"));
  await writeFile(join(dir, "secret.txt"), "from-file\n", "utf8");
  process.env.BEACON_TEST_REF = "from-env";
  try {
    const out = await resolveReferences(
      { a: "x-${env:BEACON_TEST_REF}-y", b: ["${file:secret.txt}"], c: "$${env:KEEP}", n: 3 },
      { baseDir: dir },
    );
    assert.deepEqual(out, { a: "x-from-env-y", b: ["from-file"], c: "${env:KEEP}", n: 3 });
  } finally {
    delete process.env.BEACON_TEST_REF;
  }
});

test("references fail loudly with the path, and resolvers are pluggable", async () => {
  await assert.rejects(
    resolveReferences({ spec: { x: "${env:BEACON_TEST_UNSET}" } }, { baseDir: "." }),
    /spec\.x: \$\{env:BEACON_TEST_UNSET\}: environment variable BEACON_TEST_UNSET is not set/,
  );
  await assert.rejects(resolveReferences("${vault:a}", { baseDir: "." }), /unknown reference \$\{vault:...\}/);
  registerReferenceResolver("test", async (ref) => ref.toUpperCase());
  assert.equal(await resolveReferences("${test:abc}", { baseDir: "." }), "ABC");
});

test("formatConfigYaml adds the editor schema hint and round-trips", async () => {
  const yaml = formatConfigYaml({
    apiVersion: "beacon-mc.io/v1",
    kind: "Beacon",
    manage: [],
    spec: { chat: { announcer: { enabled: false } } } as never,
  });
  assert.ok(yaml.startsWith(`# ${SCHEMA_COMMENT}\n`));
  const file = await tempFile("beacon.yaml", yaml);
  const { config } = await loadConfigFile(file);
  assert.equal(config.kind, "Beacon");
});

test("resolveTarget prefers flags, then env, then the beacon's .env", () => {
  const projectEnv = new Map([["PUBLIC_APP_URL", "https://mc.example.ts.net"]]);
  assert.deepEqual(resolveTarget({ env: { BEACON_API_TOKEN: "bcn_a" }, projectEnv }), {
    url: "https://mc.example.ts.net",
    token: "bcn_a",
  });
  assert.equal(
    resolveTarget({ env: { BEACON_URL: "https://env.example", BEACON_API_TOKEN: "t" }, projectEnv }).url,
    "https://env.example",
  );
  assert.equal(
    resolveTarget({ url: "http://flag.example", env: { BEACON_URL: "https://env.example", BEACON_API_TOKEN: "t" } }).url,
    "http://flag.example",
  );
  assert.throws(() => resolveTarget({ env: { BEACON_API_TOKEN: "t" } }), /No beacon URL/);
  assert.throws(() => resolveTarget({ env: { BEACON_URL: "https://x" } }), /BEACON_API_TOKEN/);
  assert.throws(() => resolveTarget({ env: { BEACON_URL: "mc.example", BEACON_API_TOKEN: "t" } }), /http/);
});

test("defaultSource names the repo file in GitHub Actions", () => {
  assert.equal(
    defaultSource("infra/beacon.yaml", { GITHUB_REPOSITORY: "me/mc", GITHUB_REF_NAME: "main" }, "/w"),
    "https://github.com/me/mc/blob/main/infra/beacon.yaml",
  );
  assert.equal(defaultSource("beacon.yaml", {}, "/w"), "beacon.yaml");
});

const PLAN: ConfigPlan = {
  sections: [
    {
      section: "backups",
      changes: [
        { path: "schedule.intervalHours", from: 6, to: 12 },
        { path: "announce.message", from: undefined, to: "hi" },
      ],
      server: [],
      notes: [],
      restartsServer: false,
    },
    { section: "map", changes: [], server: [], notes: [], restartsServer: false },
    {
      section: "loadouts",
      changes: [{ path: "items.survival.memory", from: "4G", to: "6G" }],
      server: [],
      notes: ["survival is active: applying restarts the server"],
      restartsServer: true,
    },
  ],
  manage: { from: [], to: ["backups", "loadouts"] },
  hasChanges: true,
  restartsServer: true,
  hash: "h",
};

test("renderPlan lists changed sections only, with a summary", () => {
  const text = renderPlan(PLAN);
  assert.match(text, /~ schedule\.intervalHours: 6 → 12/);
  assert.match(text, /\+ announce\.message = "hi"/);
  assert.doesNotMatch(text, /^map$/m);
  assert.match(text, /survival is active/);
  assert.match(text, /Plan: 3 changes in 2 sections\. Applying restarts the Minecraft server/);
  assert.match(renderPlan({ sections: [], manage: null, hasChanges: false, restartsServer: false, hash: "h" }), /No changes/);
});

test("renderPlanMarkdown renders a diff block for PR comments", () => {
  const md = renderPlanMarkdown(PLAN);
  assert.match(md, /^```diff/);
  assert.match(md, /^! schedule\.intervalHours: 6 → 12$/m);
  assert.match(md, /^\+ announce\.message = "hi"$/m);
  assert.match(md, /restarts the Minecraft server/);
});

type Recorded = { url: string; init: RequestInit };

function fakeFetch(responses: Array<{ status?: number; body: unknown }>, calls: Recorded[] = []) {
  return Object.assign(
    async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({ url: String(url), init });
      const next = responses.shift();
      if (!next) throw new Error("unexpected request");
      return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
    },
    { calls },
  ) as unknown as typeof fetch & { calls: Recorded[] };
}

test("the client sends the bearer token and surfaces API errors", async () => {
  const fetchImpl = fakeFetch([
    { body: { config: { apiVersion: "beacon-mc.io/v1", kind: "Beacon", spec: {} } } },
    { status: 400, body: { error: { code: "BAD_REQUEST", message: "beacon.yaml is not valid", issues: ["spec.x: bad"] } } },
  ]);
  const client = createConfigClient({ url: "https://mc.example/", token: "bcn_t" }, fetchImpl);
  await client.export(["map", "chat"]);
  const first = fetchImpl.calls[0]!;
  assert.equal(first.url, "https://mc.example/api/v1/config?sections=map%2Cchat");
  assert.equal((first.init.headers as Record<string, string>).authorization, "Bearer bcn_t");

  await assert.rejects(client.plan({ apiVersion: "beacon-mc.io/v1", kind: "Beacon", spec: {} }), (err: unknown) => {
    assert.ok(err instanceof ConfigApiError);
    assert.equal(err.status, 400);
    assert.deepEqual(err.issues, ["spec.x: bad"]);
    return true;
  });
});

test("the client explains a 404 as a beacon without the config API", async () => {
  const client = createConfigClient({ url: "https://old.example", token: "t" }, fakeFetch([{ status: 404, body: null }]));
  await assert.rejects(client.export(), /has no config API/);
});

test("waitForOperation follows the log until the operation ends", async () => {
  const op = (status: string) => ({ id: "op1", status, phase: null, errorMessage: null });
  const fetchImpl = fakeFetch([
    { body: { operation: op("running"), log: [{ seq: 1, level: "info", message: "backing up" }] } },
    { body: { operation: op("succeeded"), log: [{ seq: 2, level: "info", message: "started" }] } },
  ]);
  const client = createConfigClient({ url: "https://mc.example", token: "t" }, fetchImpl);
  const lines: string[] = [];
  const result = await waitForOperation(client, "op1", { intervalMs: 1, log: (l) => lines.push(l) });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(lines, ["  backing up", "  started"]);
  assert.match(fetchImpl.calls[1]!.url, /\/operations\/op1\?since=1$/);
});

test("beacon config validate exits 0 for a valid file and 1 for an invalid one", async () => {
  const good = await tempFile("beacon.yaml", `${HEADER}spec: {}\n`);
  const bad = await tempFile("beacon.yaml", `${HEADER}spec: [1]\n`);
  const log = console.log;
  const error = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    assert.equal(await main(["config", "validate", "-f", good]), 0);
    assert.equal(await main(["config", "validate", "-f", bad]), 1);
  } finally {
    console.log = log;
    console.error = error;
  }
});

test("loadConfigFile records which values came from references", async () => {
  process.env.BEACON_TEST_SECRET = "s3cret";
  try {
    const file = await tempFile(
      "beacon.yaml",
      `${HEADER}spec:\n  chat:\n    announcer:\n      message: "hi \${env:BEACON_TEST_SECRET}"\n`,
    );
    const { config, referenced } = await loadConfigFile(file);
    assert.equal((config.spec.chat as { announcer: { message: string } }).announcer.message, "hi s3cret");
    assert.deepEqual(referenced, [
      { path: ["spec", "chat", "announcer", "message"], refs: ["\${env:BEACON_TEST_SECRET}"] },
    ]);
  } finally {
    delete process.env.BEACON_TEST_SECRET;
  }
});

test("plans hide values that came from references, in text, Markdown and JSON", () => {
  const config = {
    apiVersion: "beacon-mc.io/v1",
    kind: "Beacon",
    spec: { loadouts: { items: [{ name: "survival" }] }, chat: { announcer: {} } },
  } as never;
  const plan: ConfigPlan = {
    sections: [
      {
        section: "loadouts",
        changes: [
          { path: "items.survival.env.RCON_SECRET", from: "old-secret", to: "new-secret" },
          { path: "items.survival.env.MEMORY", from: "4G", to: "6G" },
        ],
        server: [
          { path: "RCON_SECRET", from: "old-secret", to: "new-secret" },
          { path: "MEMORY", from: "4G", to: "6G" },
        ],
        notes: [],
        restartsServer: false,
      },
      { section: "chat", changes: [{ path: "announcer.message", from: undefined, to: "hi s3cret" }], server: [], notes: [], restartsServer: false },
    ],
    manage: null,
    hasChanges: true,
    restartsServer: false,
    hash: "h",
  };
  const masked = maskReferencedValues(plan, config, [
    { path: ["spec", "loadouts", "items", 0, "env", "RCON_SECRET"], refs: ["\${env:RCON}"] },
    { path: ["spec", "chat", "announcer", "message"], refs: ["\${file:motd.txt}"] },
  ]);
  const text = renderPlan(masked);
  const md = renderPlanMarkdown(masked);
  const json = JSON.stringify(masked);
  for (const out of [text, md, json]) {
    assert.doesNotMatch(out, /old-secret|new-secret|s3cret/);
  }
  assert.match(text, /items\.survival\.env\.RCON_SECRET: \(hidden\) → \(from \$\{env:RCON\}\)/);
  assert.match(text, /\+ announcer\.message = \(from \$\{file:motd\.txt\}\)/);
  assert.match(text, /items\.survival\.env\.MEMORY: "4G" → "6G"/);
  assert.match(text, /Server: RCON_SECRET \(hidden\) → \(from \$\{env:RCON\}\)/);
  assert.match(text, /Server: MEMORY "4G" → "6G"/);
});

test("Markdown plans use a fence no value can close", () => {
  const md = renderPlanMarkdown({
    sections: [{ section: "chat", changes: [{ path: "announcer.message", from: "a", to: "```x" }], server: [], notes: [], restartsServer: false }],
    manage: null,
    hasChanges: true,
    restartsServer: false,
    hash: "h",
  });
  assert.ok(md.startsWith("````diff\n"));
  assert.ok(md.trimEnd().endsWith("\n````"));
});

test("export escapes literal references so the file loads back unchanged", async () => {
  assert.deepEqual(escapeReferences({ a: ["use \${env:X} literally"], b: "$5 {ok}" }), {
    a: ["use $\${env:X} literally"],
    b: "$5 {ok}",
  });
  const config = {
    apiVersion: "beacon-mc.io/v1",
    kind: "Beacon",
    spec: { chat: { announcer: { message: "type \${env:HOME} to see it" } } },
  } as never;
  const file = await tempFile("beacon.yaml", formatConfigYaml(config));
  const loaded = await loadConfigFile(file);
  assert.equal(
    (loaded.config.spec.chat as { announcer: { message: string } }).announcer.message,
    "type \${env:HOME} to see it",
  );
  assert.deepEqual(loaded.referenced, []);
});
