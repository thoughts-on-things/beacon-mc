import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { buildMovePlanLines, MoveError, moveProject, resolveMoveTarget } from "./move.js";

test("resolveMoveTarget resolves both sides to absolute paths", () => {
  const { source, dest } = resolveMoveTarget("a/b", "a/c");
  assert.equal(source, path.resolve("a/b"));
  assert.equal(dest, path.resolve("a/c"));
});

test("resolveMoveTarget rejects a no-op move (including after normalization)", () => {
  assert.throws(() => resolveMoveTarget("/srv/x", "/srv/x"), MoveError);
  assert.throws(() => resolveMoveTarget("/srv/x", "/srv/./x"), MoveError);
  assert.throws(() => resolveMoveTarget("/srv/x", "/srv/y/../x"), MoveError);
});

test("resolveMoveTarget rejects nesting in either direction", () => {
  // Destination inside the source would recurse the copy into itself.
  assert.throws(() => resolveMoveTarget("/srv/x", "/srv/x/inner"), MoveError);
  // Source inside the destination would delete the source's own parent.
  assert.throws(() => resolveMoveTarget("/srv/x/inner", "/srv/x"), MoveError);
});

test("resolveMoveTarget allows the common boot-disk -> data-volume move", () => {
  const { source, dest } = resolveMoveTarget("/home/ubuntu/.beacon", "/srv/beacon");
  // Paths come back platform-resolved (drive-prefixed under a Windows
  // checkout), so compare through the same resolution.
  assert.equal(source, path.resolve("/home/ubuntu/.beacon"));
  assert.equal(dest, path.resolve("/srv/beacon"));
});

test("resolveMoveTarget does not treat a shared path prefix as nesting", () => {
  // /srv/beacon2 is NOT inside /srv/beacon despite the string prefix.
  assert.doesNotThrow(() => resolveMoveTarget("/srv/beacon", "/srv/beacon2"));
});

test("buildMovePlanLines names what moves and what stays put", () => {
  const lines = buildMovePlanLines({
    source: "/home/ubuntu/.beacon",
    dest: "/srv/beacon",
    projectName: "survival",
    crossDevice: true,
  }).join("\n");
  assert.match(lines, /survival/);
  assert.match(lines, /\/home\/ubuntu\/\.beacon/);
  assert.match(lines, /\/srv\/beacon/);
  assert.match(lines, /data\//);
  assert.match(lines, /backups\//);
  assert.match(lines, /map-output/);
  assert.match(lines, /copy across filesystems/);
});

test("buildMovePlanLines describes a same-filesystem move as a rename", () => {
  const lines = buildMovePlanLines({
    source: "/srv/a",
    dest: "/srv/b",
    projectName: "survival",
    crossDevice: false,
  }).join("\n");
  assert.match(lines, /rename \(same filesystem\)/);
  assert.doesNotMatch(lines, /copy across filesystems/);
});

// End-to-end orchestration with the compose runner stubbed: no Docker needed,
// but the real filesystem move + env rewrite + registry update + stop/start
// ordering all run.
test("moveProject relocates the dir, rewrites env, and bounces the stack", async () => {
  // Canonicalise the temp root: moveProject resolves its source through
  // realpath (move.ts), and on macOS tmpdir() is itself a symlink
  // (/var → /private/var), so the raw mkdtemp path wouldn't match the dirs
  // moveProject hands back. No-op on Linux, where tmpdir() isn't symlinked.
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "beacon-move-")));
  const prevRegistry = process.env.BEACON_REGISTRY_PATH;
  try {
    const source = path.join(root, "src");
    const dest = path.join(root, "dst");
    await mkdir(path.join(source, "data"), { recursive: true });
    await mkdir(path.join(source, "backups"), { recursive: true });
    await writeFile(
      path.join(source, ".env"),
      `COMPOSE_PROJECT_NAME=survival\nBEACON_PROJECT_DIR=${source}\n`,
    );
    await writeFile(path.join(source, "docker-compose.yml"), "services: {}\n");
    await writeFile(path.join(source, "docker-compose.release.yml"), "services: {}\n");
    await writeFile(path.join(source, "data", "level.dat"), "WORLD");
    await writeFile(path.join(source, "backups", "b1.tar"), "BACKUP");

    process.env.BEACON_REGISTRY_PATH = path.join(root, "projects.json");
    const calls: Array<{ dir: string; args: string[] }> = [];
    const code = await moveProject({
      dir: source,
      dest,
      yes: true,
      link: false,
      runCompose: async (dir, args) => {
        calls.push({ dir, args });
        return 0;
      },
    });

    assert.equal(code, 0);
    // Source is gone; world + backups carried over intact.
    await assert.rejects(stat(source));
    assert.equal(await readFile(path.join(dest, "data", "level.dat"), "utf8"), "WORLD");
    assert.equal(await readFile(path.join(dest, "backups", "b1.tar"), "utf8"), "BACKUP");
    // BEACON_PROJECT_DIR now tracks the new home. Plain-string checks: a
    // RegExp built from the path would need escaping on Windows (backslashes).
    assert.ok(
      (await readFile(path.join(dest, ".env"), "utf8")).includes(
        `BEACON_PROJECT_DIR=${dest}\n`,
      ),
    );
    // Registry points at the destination. Match the JSON-encoded form: on
    // Windows the stored path's backslashes are escaped in the JSON text.
    assert.ok(
      (await readFile(process.env.BEACON_REGISTRY_PATH, "utf8")).includes(
        JSON.stringify(dest).slice(1, -1),
      ),
    );
    // Stopped at the source, started at the destination — in that order.
    assert.deepEqual(
      calls.map((c) => c.args),
      [["down"], ["up", "-d"]],
    );
    assert.equal(calls[0]?.dir, source);
    assert.equal(calls[1]?.dir, dest);
  } finally {
    if (prevRegistry === undefined) delete process.env.BEACON_REGISTRY_PATH;
    else process.env.BEACON_REGISTRY_PATH = prevRegistry;
    await rm(root, { recursive: true, force: true });
  }
});

test("moveProject refuses a non-empty destination and leaves the stack alone", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "beacon-move-"));
  try {
    const source = path.join(root, "src");
    const dest = path.join(root, "dst");
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, ".env"), "COMPOSE_PROJECT_NAME=survival\n");
    await writeFile(path.join(source, "docker-compose.yml"), "services: {}\n");
    await writeFile(path.join(source, "docker-compose.release.yml"), "services: {}\n");
    await mkdir(dest, { recursive: true });
    await writeFile(path.join(dest, "keep"), "x");

    let composeCalled = false;
    const code = await moveProject({
      dir: source,
      dest,
      yes: true,
      link: false,
      runCompose: async () => {
        composeCalled = true;
        return 0;
      },
    });

    assert.equal(code, 1);
    assert.equal(composeCalled, false, "must not stop the stack when the move can't proceed");
    // Source untouched.
    assert.ok((await stat(source)).isDirectory());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// A prior move of the default dir leaves `~/.beacon` as a symlink, so a second
// move resolves a symlinked source. It must move the real data (not the link)
// and re-point the link, never orphan the directory it pointed at.
test("moveProject follows a symlinked source and re-points the link", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "beacon-move-"));
  const prevRegistry = process.env.BEACON_REGISTRY_PATH;
  try {
    const real = path.join(root, "real");
    const link = path.join(root, "link");
    const dest = path.join(root, "dest");
    await mkdir(path.join(real, "data"), { recursive: true });
    await writeFile(path.join(real, ".env"), "COMPOSE_PROJECT_NAME=survival\n");
    await writeFile(path.join(real, "docker-compose.yml"), "services: {}\n");
    await writeFile(path.join(real, "docker-compose.release.yml"), "services: {}\n");
    await writeFile(path.join(real, "data", "level.dat"), "WORLD");
    await symlink(real, link);

    process.env.BEACON_REGISTRY_PATH = path.join(root, "projects.json");
    const code = await moveProject({
      dir: link,
      dest,
      yes: true,
      link: true,
      runCompose: async () => 0,
    });

    assert.equal(code, 0);
    // The real data moved to dest; the real source dir is gone, not orphaned.
    assert.equal(await readFile(path.join(dest, "data", "level.dat"), "utf8"), "WORLD");
    await assert.rejects(stat(real));
    // The link the operator passed now resolves to the new location.
    assert.equal(await realpath(link), await realpath(dest));
  } finally {
    if (prevRegistry === undefined) delete process.env.BEACON_REGISTRY_PATH;
    else process.env.BEACON_REGISTRY_PATH = prevRegistry;
    await rm(root, { recursive: true, force: true });
  }
});

test("moveProject refuses a project that doesn't pin COMPOSE_PROJECT_NAME", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "beacon-move-"));
  try {
    const source = path.join(root, "src");
    const dest = path.join(root, "dst");
    await mkdir(source, { recursive: true });
    // No COMPOSE_PROJECT_NAME -> Docker derives it from the dir name, which
    // changes in the move and would orphan the named volumes.
    await writeFile(path.join(source, ".env"), "BEACON_INSTANCE=survival\n");
    await writeFile(path.join(source, "docker-compose.yml"), "services: {}\n");
    await writeFile(path.join(source, "docker-compose.release.yml"), "services: {}\n");

    let composeCalled = false;
    const code = await moveProject({
      dir: source,
      dest,
      yes: true,
      link: false,
      runCompose: async () => {
        composeCalled = true;
        return 0;
      },
    });

    assert.equal(code, 1);
    assert.equal(composeCalled, false, "must not stop the stack");
    assert.ok((await stat(source)).isDirectory(), "source untouched");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
