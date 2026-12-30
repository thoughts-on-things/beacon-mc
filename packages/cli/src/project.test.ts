import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDocument } from "yaml";
import {
  composeArgs,
  composeOptionsFromEnv,
  GENERATED_TEMPLATE_FILES,
  initProject,
  projectComposeOptions,
  projectOverlays,
  projectOverlaysFromEnv,
  projectTemplateDrift,
  restoreProjectTemplates,
  snapshotProjectTemplates,
  syncProjectTemplates,
  writeProjectEnvValue,
} from "./project.js";
import { parseEnvFile } from "./env.js";

async function scaffold(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "beacon-project-"));
  await initProject({ dir, force: true, appUrl: "https://mc.example.ts.net" });
  return dir;
}

test("composeArgs layers the base, release, and any extra overlays as -f flags", () => {
  assert.deepEqual(composeArgs(["up", "-d"]), [
    "compose",
    "-f",
    "docker-compose.yml",
    "-f",
    "docker-compose.release.yml",
    "up",
    "-d",
  ]);
  assert.deepEqual(composeArgs(["pull"], { overlays: ["docker-compose.local.yml"] }), [
    "compose",
    "-f",
    "docker-compose.yml",
    "-f",
    "docker-compose.release.yml",
    "-f",
    "docker-compose.local.yml",
    "pull",
  ]);
  assert.deepEqual(composeArgs(["up", "-d"], { sharedIngress: true, overlays: ["docker-compose.local.yml"] }), [
    "compose",
    "-f",
    "docker-compose.yml",
    "-f",
    "docker-compose.release.yml",
    "-f",
    "docker-compose.ingress.yml",
    "-f",
    "docker-compose.local.yml",
    "up",
    "-d",
  ]);
});

async function projectWithEnv(env: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "beacon-overlay-"));
  await writeFile(join(dir, ".env"), env);
  return dir;
}

// `.env` holds the RCON password, admin-rpc bearer token, and session secret.
// It must be owner-only so an unprivileged user on the host can't read those
// secrets. Skipped on Windows, where POSIX mode bits don't apply.
test("initProject writes .env owner-only (0o600)", { skip: process.platform === "win32" }, async () => {
  const dir = await scaffold();
  const mode = (await stat(join(dir, ".env"))).mode & 0o777;
  assert.equal(mode, 0o600);
});

test("writeProjectEnvValue re-asserts .env 0o600 on overwrite", { skip: process.platform === "win32" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "beacon-env-perms-"));
  // Simulate an .env scaffolded by an older CLI as world-readable.
  await writeFile(join(dir, ".env"), "MC_RCON_PASSWORD=old\n", { mode: 0o644 });
  await writeProjectEnvValue(dir, "MC_RCON_PASSWORD", "new");
  const mode = (await stat(join(dir, ".env"))).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.equal(parseEnvFile(await readFile(join(dir, ".env"), "utf8")).get("MC_RCON_PASSWORD"), "new");
});

test("projectOverlays: local mode layers the web-port overlay", async () => {
  const dir = await projectWithEnv("COMPOSE_PROFILES=local\n");
  assert.deepEqual(await projectOverlays(dir), ["docker-compose.local.yml"]);
  assert.deepEqual(projectOverlaysFromEnv(parseEnvFile("COMPOSE_PROFILES=local\n")), ["docker-compose.local.yml"]);
});

test("projectOverlays: custom-domain mode layers nothing", async () => {
  const dir = await projectWithEnv("COMPOSE_PROFILES=custom-domain\n");
  assert.deepEqual(await projectOverlays(dir), []);
});

// The migration matrix for the Tailscale kernel overlay. "absent → kernel" keeps
// existing Linux installs on kernel networking through an upgrade.
test("projectOverlays: tailscale with no TS_USERSPACE (existing Linux install) layers the kernel overlay", async () => {
  const dir = await projectWithEnv("COMPOSE_PROFILES=tailscale\n");
  assert.deepEqual(await projectOverlays(dir), ["docker-compose.tailscale-kernel.yml"]);
});

test("projectOverlays: tailscale with TS_USERSPACE=false (fresh Linux) layers the kernel overlay", async () => {
  const dir = await projectWithEnv("COMPOSE_PROFILES=tailscale\nTS_USERSPACE=false\n");
  assert.deepEqual(await projectOverlays(dir), ["docker-compose.tailscale-kernel.yml"]);
});

test("projectOverlays: tailscale with TS_USERSPACE=true (fresh macOS/Windows) layers nothing", async () => {
  const dir = await projectWithEnv("COMPOSE_PROFILES=tailscale\nTS_USERSPACE=true\n");
  assert.deepEqual(await projectOverlays(dir), []);
});

test("projectOverlays degrades to no overlays when the .env is unreadable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "beacon-empty-"));
  assert.deepEqual(await projectOverlays(dir), []);
  assert.deepEqual(await projectComposeOptions(dir), {});
});

test("projectComposeOptions resolves shared ingress and platform overlays together", async () => {
  const dir = await projectWithEnv("COMPOSE_PROFILES=custom-domain-shared\nTS_USERSPACE=true\n");
  assert.deepEqual(await projectComposeOptions(dir), { sharedIngress: true, overlays: [] });
  assert.deepEqual(composeOptionsFromEnv(parseEnvFile("COMPOSE_PROFILES=local\n")), {
    sharedIngress: false,
    overlays: ["docker-compose.local.yml"],
  });
});

test("scaffolded Compose passes the pinned version to both the dashboard and admin-rpc", async () => {
  const dir = await scaffold();
  const compose = parseDocument(await readFile(join(dir, "docker-compose.yml"), "utf8"));
  for (const service of ["web", "admin-rpc"]) {
    const version = compose.getIn(["services", service, "environment", "BEACON_VERSION"]);
    assert.equal(version, "${BEACON_VERSION:-}", service);
  }
});

test("a freshly scaffolded project has no template drift", async () => {
  const dir = await scaffold();
  assert.deepEqual(await projectTemplateDrift(dir), []);
  assert.deepEqual(await syncProjectTemplates(dir), []);
});

test("a stale compose file is detected as drift and healed by sync", async () => {
  const dir = await scaffold();
  const compose = join(dir, "docker-compose.yml");
  // Simulate an install scaffolded before a template change (e.g. the admin-rpc
  // GH_TOKEN wiring): strip a chunk so the deployed copy no longer matches.
  const original = await readFile(compose, "utf8");
  await writeFile(compose, original.replace(/\n/, "\n# (stale install)\n"));

  assert.deepEqual(await projectTemplateDrift(dir), ["docker-compose.yml"]);

  const refreshed = await syncProjectTemplates(dir);
  assert.deepEqual(refreshed, ["docker-compose.yml"]);
  assert.equal(await readFile(compose, "utf8"), original);
  assert.deepEqual(await projectTemplateDrift(dir), []);
});

test("sync never touches .env or world data", async () => {
  const dir = await scaffold();
  const envBefore = await readFile(join(dir, ".env"), "utf8");
  await writeFile(join(dir, "docker-compose.yml"), "drifted");

  await syncProjectTemplates(dir);

  assert.equal(await readFile(join(dir, ".env"), "utf8"), envBefore);
});

test("snapshot + restore round-trips the generated files", async () => {
  const dir = await scaffold();
  const snapshot = await snapshotProjectTemplates(dir);
  assert.equal(snapshot.size, GENERATED_TEMPLATE_FILES.length);

  // A "forward" sync mutates the files; restoring the snapshot undoes it.
  for (const file of GENERATED_TEMPLATE_FILES) {
    await writeFile(join(dir, file), "new-topology");
  }
  await restoreProjectTemplates(dir, snapshot);

  for (const [file, body] of snapshot) {
    assert.equal(await readFile(join(dir, file), "utf8"), body);
  }
});
