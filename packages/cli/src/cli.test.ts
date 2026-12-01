import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "./cli.js";
import { initProject } from "./project.js";
import { rememberProject } from "./project-registry.js";

async function withIsolatedFleet(
  beacons: Array<{ name: string }>,
  fn: (dirs: string[]) => Promise<void>,
): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "beacon-fleet-home-"));
  const saved = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    BEACON_REGISTRY_PATH: process.env.BEACON_REGISTRY_PATH,
  };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.BEACON_REGISTRY_PATH = join(home, "projects.json");
  try {
    const dirs: string[] = [];
    for (const beacon of beacons) {
      const dir = await mkdtemp(join(tmpdir(), `beacon-fleet-${beacon.name}-`));
      await initProject({ dir, force: true, instanceName: beacon.name, appUrl: "https://mc.example.ts.net" });
      await rememberProject(dir, beacon.name);
      dirs.push(dir);
    }
    await fn(dirs);
  } finally {
    process.env.HOME = saved.HOME;
    process.env.USERPROFILE = saved.USERPROFILE;
    if (saved.BEACON_REGISTRY_PATH == null) delete process.env.BEACON_REGISTRY_PATH;
    else process.env.BEACON_REGISTRY_PATH = saved.BEACON_REGISTRY_PATH;
  }
}

test("down without --dir fans out across every registered beacon", async () => {
  await withIsolatedFleet([{ name: "alpha" }, { name: "beta" }], async () => {
    const { stdout } = await captureStdout(() => main(["down", "--no-color"]));
    assert.match(stdout, /Stopping 2 beacons:/);
    assert.match(stdout, /alpha/);
    assert.match(stdout, /beta/);
  });
});

test("down --dir targets a single beacon, never the fleet", async () => {
  await withIsolatedFleet([{ name: "alpha" }, { name: "beta" }], async (dirs) => {
    const { stdout } = await captureStdout(() => main(["down", "--no-color", "--dir", dirs[0]!]));
    assert.doesNotMatch(stdout, /beacons:/);
  });
});

test("create --yes requires a public web URL", async () => {
  await assert.rejects(
    () => main(["create", "/tmp/beacon-cli-test", "--yes"]),
    /Public web URL is required for non-interactive create/,
  );
});

test("create --yes writes the recommended Minecraft runtime by default", async () => {
  const dir = await mkdtemp(join(tmpdir(), "beacon-cli-create-defaults-"));

  await main([
    "create",
    dir,
    "--yes",
    "--app-url",
    "https://mc.example.ts.net",
    "--tailscale-auth-key",
    "tskey-test",
  ]);

  const env = await readFile(join(dir, ".env"), "utf8");
  assert.match(env, /^MC_IMAGE=itzg\/minecraft-server:java25$/m);
  assert.match(env, /^MC_VERSION=26\.3$/m);
});

test("interactive first run is owned by bare beacon, not create", async () => {
  await assert.rejects(
    () => main(["create", "/tmp/beacon-cli-test"]),
    /beacon create.*non-interactive.*beacon --dir <path>/s,
  );
});

test("unknown commands fail with a commander suggestion", async () => {
  const { code, stderr } = await captureStderr(() => main(["creat"]));

  assert.equal(code, 1);
  assert.match(stderr, /unknown command 'creat'/);
  assert.match(stderr, /Did you mean create/);
});

test("bare non-tty invocation prints help instead of exiting silently", async () => {
  const { code, stdout } = await captureStdout(() => main([]));

  assert.equal(code, 0);
  assert.match(stdout, /Usage: beacon/);
  assert.match(stdout, /beacon create/);
});

test("help advertises only host-ops commands, not admin-rpc duplicates", async () => {
  const { stdout } = await captureStdout(() => main(["--help"]));

  for (const cut of ["beacon operations", "beacon snapshots", "beacon backups", "beacon directory", "beacon lifecycle", "beacon server", "beacon actor", "beacon atlas"]) {
    assert.equal(stdout.includes(cut), false, `help should no longer advertise '${cut}'`);
  }
});

test("logs validates tail before running docker", async () => {
  const { code, stderr } = await captureStderr(() => main(["logs", "--tail", "nope"]));

  assert.equal(code, 1);
  assert.match(stderr, /Invalid --tail/);
});

test("upgrade shows a plan before mutating release config", async () => {
  const dir = await mkdtemp(join(tmpdir(), "beacon-cli-upgrade-"));
  await writeFile(join(dir, ".env"), "BEACON_VERSION=1.0.0\n");

  const { code, stdout } = await captureStdout(() => main(["upgrade", "1.2.0", "--dir", dir]));

  assert.equal(code, 1);
  assert.match(stdout, /Beacon upgrade plan/);
  assert.match(stdout, /Current.*1\.0\.0/s);
  assert.match(await readFile(join(dir, ".env"), "utf8"), /BEACON_VERSION=1\.0\.0/);
});

test("upgrade without --dir plans the whole fleet and never pins one in the run hint", async () => {
  await withIsolatedFleet([{ name: "alpha" }, { name: "beta" }], async (dirs) => {
    const { code, stdout } = await captureStdout(() =>
      main(["upgrade", "1.2.0", "--no-color"]),
    );

    assert.equal(code, 1);
    assert.match(stdout, /Beacon upgrade plan/);
    assert.match(stdout, /Beacons \(2\)/);
    assert.match(stdout, /alpha/);
    assert.match(stdout, /beta/);
    // The run hint must stay fleet-wide (no --dir) so confirming upgrades all.
    assert.match(stdout, /beacon upgrade 1\.2\.0 --yes/);
    assert.doesNotMatch(stdout, /--yes --dir/);
    // Plan is a no-op: neither beacon's pin changed.
    for (const dir of dirs) {
      assert.doesNotMatch(await readFile(join(dir, ".env"), "utf8"), /BEACON_VERSION=1\.2\.0/);
    }
  });
});

test("upgrade --dir plans a single beacon and pins it in the run hint", async () => {
  await withIsolatedFleet([{ name: "alpha" }, { name: "beta" }], async (dirs) => {
    const { code, stdout } = await captureStdout(() =>
      main(["upgrade", "1.2.0", "--no-color", "--dir", dirs[0]!]),
    );

    assert.equal(code, 1);
    assert.match(stdout, /Beacon upgrade plan/);
    assert.doesNotMatch(stdout, /Beacons \(/);
    assert.match(stdout, new RegExp(`--yes --dir ${dirs[0]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  });
});

test("installer guides operators to unified onboarding and documents scripted create", async () => {
  const installer = await readFile(new URL("../install.sh", import.meta.url), "utf8");
  const deployDocs = await readFile(new URL("../../../docs/DEPLOY.md", import.meta.url), "utf8");
  const customDomainDocs = await readFile(new URL("../../../docs/CUSTOM_DOMAIN.md", import.meta.url), "utf8");

  assert.match(installer, /beacon.*# guided setup \+ deploy in ~\/\.beacon/);
  assert.match(deployDocs, /beacon\s+# creates and deploys ~\/\.beacon/);
  assert.match(customDomainDocs, /beacon create --yes --mode custom/);
});

test("release overlay pins the published beacon images", async () => {
  // The registry host is parameterized (BEACON_IMAGE_REGISTRY) but defaults to
  // Beacon's own registry, registry.beacon-mc.io. The Atlas directory is not
  // part of a beacon stack, so the overlay never references it.
  const overlay = await readFile(new URL("../templates/docker-compose.release.yml", import.meta.url), "utf8");

  for (const app of ["web", "admin-rpc"]) {
    assert.match(
      overlay,
      new RegExp(
        String.raw`${app}:\n(?:\s+#.*\n)*\s+build: !reset null\n\s+image: \$\{BEACON_IMAGE_REGISTRY:-registry\.beacon-mc\.io\}/thoughts-on-things/beacon/${app}:`,
      ),
    );
  }
  assert.doesNotMatch(overlay, /atlas/);
});

async function captureStderr(fn: () => Promise<number>) {
  const originalWrite = process.stderr.write;
  let stderr = "";

  process.stderr.write = ((chunk: string | Uint8Array, ...args: unknown[]) => {
    stderr += chunk.toString();
    const callback = args.find((arg): arg is () => void => typeof arg === "function");
    callback?.();
    return true;
  }) as typeof process.stderr.write;

  try {
    return { code: await fn(), stderr };
  } finally {
    process.stderr.write = originalWrite;
  }
}

async function captureStdout(fn: () => Promise<number>) {
  const originalWrite = process.stdout.write;
  let stdout = "";

  process.stdout.write = ((chunk: string | Uint8Array, ...args: unknown[]) => {
    stdout += chunk.toString();
    const callback = args.find((arg): arg is () => void => typeof arg === "function");
    callback?.();
    return true;
  }) as typeof process.stdout.write;

  try {
    return { code: await fn(), stdout };
  } finally {
    process.stdout.write = originalWrite;
  }
}
