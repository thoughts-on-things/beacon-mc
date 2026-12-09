import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const composeFiles = [
  new URL("../templates/docker-compose.yml", import.meta.url),
  new URL("../../../docker-compose.yml", import.meta.url),
];

for (const file of composeFiles) {
  test(`${file.pathname.split("/").slice(-2).join("/")}: heap grows on demand and is returned when idle`, async () => {
    const compose = await readFile(file, "utf8");
    // MEMORY alone makes itzg set Xms=Xmx, which commits the whole heap at boot.
    assert.match(compose, /^\s+INIT_MEMORY: \$\{MC_INIT_MEMORY:-1G\}$/m);
    assert.match(compose, /^\s+JVM_XX_OPTS: ".*-XX:G1PeriodicGCInterval=\d+.*"$/m);
  });
}
