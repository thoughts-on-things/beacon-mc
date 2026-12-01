import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

if (!existsSync(".git") || process.env.CI === "true") {
  process.exit(0);
}

const result = spawnSync("lefthook", ["install"], {
  shell: true,
  stdio: "inherit",
});

if (result.error) {
  throw result.error;
}

process.exit(result.status ?? 1);
