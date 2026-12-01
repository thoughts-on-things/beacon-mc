import { copyFile, mkdir, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const outDir = path.join(root, "dist-artifacts");

await rm(outDir, { force: true, recursive: true });
await mkdir(outDir, { recursive: true });

const pack = spawnSync("npm", ["pack", "--json", "--pack-destination", outDir], {
  cwd: root,
  encoding: "utf8",
});

if (pack.status !== 0) {
  process.stderr.write(pack.stderr);
  process.exit(pack.status ?? 1);
}

const [packed] = JSON.parse(pack.stdout);
if (packed == null || typeof packed.filename !== "string") {
  throw new Error(`Could not parse npm pack output: ${pack.stdout}`);
}

const source = path.join(outDir, packed.filename);
const versioned = path.join(outDir, `beacon-cli-${packed.version}.tgz`);
const stable = path.join(outDir, "beacon-cli.tgz");

await copyFile(source, versioned);
await copyFile(source, stable);

console.log(`Wrote ${path.relative(root, stable)}`);
console.log(`Wrote ${path.relative(root, versioned)}`);
