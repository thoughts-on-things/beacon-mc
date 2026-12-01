import assert from "node:assert/strict";
import test from "node:test";
import {
  beaconImagePrunePrefixes,
  beaconImageRepoPrefix,
  planImagePrune,
  pruneBeaconImages,
} from "./prune.js";
import type { CommandResult } from "./exec.js";

const PREFIX = "registry.beacon-mc.io/thoughts-on-things/beacon";

test("planImagePrune removes only superseded Beacon images", () => {
  const images = [
    `${PREFIX}/web:0.40.0`,
    `${PREFIX}/web:0.41.0`,
    `${PREFIX}/web:0.42.0`,
    `${PREFIX}/admin-rpc:0.40.0`,
    `${PREFIX}/admin-rpc:0.42.0`,
    `${PREFIX}/cli:0.39.0`,
    `${PREFIX}/cli:0.42.0`,
    // moving tag pins must survive
    `${PREFIX}/web:latest`,
    // never touch upstream images
    "itzg/minecraft-server:java25",
    "caddy:2-alpine",
    // dangling entries are left to `docker image prune`
    `${PREFIX}/web:<none>`,
  ];
  assert.deepEqual(
    planImagePrune(images, { prefix: PREFIX, keepVersions: ["0.42.0", "0.41.0"] }),
    [`${PREFIX}/web:0.40.0`, `${PREFIX}/admin-rpc:0.40.0`, `${PREFIX}/cli:0.39.0`],
  );
});

test("planImagePrune keeps versions v-prefix-insensitively", () => {
  const images = [`${PREFIX}/web:v0.42.0`, `${PREFIX}/web:0.41.0`];
  assert.deepEqual(
    planImagePrune(images, { prefix: PREFIX, keepVersions: ["0.42.0"] }),
    [`${PREFIX}/web:0.41.0`],
  );
});

test("beaconImageRepoPrefix honors the fork override", () => {
  assert.equal(beaconImageRepoPrefix({}), PREFIX);
  assert.equal(
    beaconImageRepoPrefix({ BEACON_IMAGE_REPO_PREFIX: "ghcr.io/myfork/beacon/" }),
    "ghcr.io/myfork/beacon",
  );
});

test("beaconImageRepoPrefix swaps only the host for BEACON_IMAGE_REGISTRY", () => {
  // The distribution cutover knob: host flips, repo path is preserved so prune
  // reaps the same images the stack now pulls from the new registry.
  assert.equal(
    beaconImageRepoPrefix({ BEACON_IMAGE_REGISTRY: "registry.beacon-mc.io" }),
    "registry.beacon-mc.io/thoughts-on-things/beacon",
  );
  // A trailing slash is tolerated, and an explicit full prefix still wins.
  assert.equal(
    beaconImageRepoPrefix({ BEACON_IMAGE_REGISTRY: "registry.beacon-mc.io/" }),
    "registry.beacon-mc.io/thoughts-on-things/beacon",
  );
  assert.equal(
    beaconImageRepoPrefix({
      BEACON_IMAGE_REGISTRY: "registry.beacon-mc.io",
      BEACON_IMAGE_REPO_PREFIX: "ghcr.io/myfork/beacon",
    }),
    "ghcr.io/myfork/beacon",
  );
});

test("pruneBeaconImages is best-effort: in-use images are skipped, not fatal", async () => {
  const calls: string[][] = [];
  const runner = async (_cmd: string, args: string[]): Promise<CommandResult> => {
    calls.push(args);
    if (args[0] === "images") {
      return {
        code: 0,
        stdout: `${PREFIX}/web:0.40.0\n${PREFIX}/admin-rpc:0.40.0\n`,
        stderr: "",
      };
    }
    // first rmi fails (in use), second succeeds
    const inUse = args[1]?.includes("web");
    return { code: inUse ? 1 : 0, stdout: "", stderr: inUse ? "image is in use" : "" };
  };

  const result = await pruneBeaconImages({ keepVersions: ["0.42.0"], runner, env: {} });
  assert.deepEqual(result.removed, [`${PREFIX}/admin-rpc:0.40.0`]);
  assert.deepEqual(result.skipped, [`${PREFIX}/web:0.40.0`]);
  assert.equal(result.error, null);
  assert.equal(calls[0]?.[0], "images");
});

test("pruneBeaconImages surfaces a docker listing failure without throwing", async () => {
  const runner = async (): Promise<CommandResult> => ({
    code: 1,
    stdout: "",
    stderr: "cannot connect to the docker daemon",
  });
  const result = await pruneBeaconImages({ keepVersions: ["0.42.0"], runner, env: {} });
  assert.deepEqual(result.removed, []);
  assert.match(result.error ?? "", /docker daemon/);
});

const LEGACY = "ghcr.io/thoughts-on-things/beacon";

test("beaconImagePrunePrefixes also sweeps legacy ghcr.io only on the default", () => {
  // Default (no override): sweep the new default AND the legacy GHCR pile so a
  // cutover upgrade reclaims the old images it no longer pulls.
  assert.deepEqual(beaconImagePrunePrefixes({}), [PREFIX, LEGACY]);
  // An explicit registry/prefix is the operator's choice — sweep only that one.
  assert.deepEqual(
    beaconImagePrunePrefixes({ BEACON_IMAGE_REGISTRY: "registry.beacon-mc.io" }),
    [PREFIX],
  );
  assert.deepEqual(beaconImagePrunePrefixes({ BEACON_IMAGE_REGISTRY: "ghcr.io" }), [
    LEGACY,
  ]);
  assert.deepEqual(
    beaconImagePrunePrefixes({ BEACON_IMAGE_REPO_PREFIX: "ghcr.io/myfork/beacon" }),
    ["ghcr.io/myfork/beacon"],
  );
});

test("pruneBeaconImages reaps the legacy GHCR pile during the cutover upgrade", async () => {
  // Host upgraded across the cutover (no BEACON_IMAGE_REGISTRY): current images
  // are under registry.beacon-mc.io, but the superseded pile is still on ghcr.io.
  const byPrefix: Record<string, string> = {
    [PREFIX]: `${PREFIX}/web:0.42.0\n${PREFIX}/web:0.41.0\n`,
    [LEGACY]: `${LEGACY}/web:0.41.0\n${LEGACY}/web:0.40.0\n${LEGACY}/admin-rpc:0.40.0\n`,
  };
  const runner = async (_cmd: string, args: string[]): Promise<CommandResult> => {
    if (args[0] === "images") {
      const filter =
        args
          .find((a) => a.startsWith("reference="))
          ?.slice("reference=".length)
          .replace(/\/\*$/, "") ?? "";
      return { code: 0, stdout: byPrefix[filter] ?? "", stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" }; // rmi
  };

  const result = await pruneBeaconImages({
    keepVersions: ["0.42.0", "0.41.0"],
    runner,
    env: {},
  });
  // Keeps current+previous everywhere; removes the older GHCR pile.
  assert.deepEqual(result.removed.sort(), [
    `${LEGACY}/admin-rpc:0.40.0`,
    `${LEGACY}/web:0.40.0`,
  ]);
  assert.equal(result.error, null);
});
