import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const minor = (version: string) => version.split(".").slice(0, 2).join(".");

// `tauri build` rejects an npm package whose Rust crate is on another minor.
// That build only runs in a release, and dependency bumps touch just the npm
// half, so catch it here.
test("every @tauri-apps package matches its Rust crate's major.minor", () => {
  const crates = new Map(
    [...read("src-tauri/Cargo.lock").matchAll(/name = "(tauri[^"]*)"\r?\nversion = "([^"]+)"/g)].map(
      ([, name, version]) => [name, version] as const,
    ),
  );
  const { dependencies } = JSON.parse(read("package.json")) as {
    dependencies: Record<string, string>;
  };
  const names = Object.keys(dependencies).filter((name) => name.startsWith("@tauri-apps/"));
  assert.ok(names.length > 0);

  for (const name of names) {
    const manifest = `node_modules/${name}/package.json`;
    assert.ok(existsSync(new URL(`../${manifest}`, import.meta.url)), `${name} is not installed`);
    const { version } = JSON.parse(read(manifest)) as { version: string };
    const crate = name === "@tauri-apps/api" ? "tauri" : name.replace("@tauri-apps/", "tauri-");
    const locked = crates.get(crate);
    assert.ok(locked, `${crate} is not in Cargo.lock`);
    assert.equal(
      minor(locked),
      minor(version),
      `${crate} ${locked} and ${name} ${version} differ: bump ${crate} in src-tauri/Cargo.toml and run cargo update -p ${crate}`,
    );
  }
});
