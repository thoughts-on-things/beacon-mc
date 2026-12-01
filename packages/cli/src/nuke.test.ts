import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { buildDockerRmArgs, buildNukePlan, NUKE_CONFIRM_TOKEN, nukeBeacon } from "./nuke.js";

test("default plan preserves Caddy cert state to dodge Let's Encrypt rate limits", () => {
  const plan = buildNukePlan("/tmp/beacon");
  const labels = plan.map((s) => s.label);
  assert.deepEqual(labels, [
    "Compose stack",
    "Stray containers",
    "Stray volumes",
    "Project directory",
  ]);
  // User-data volumes still go.
  assert.match(plan[2]!.detail, /\bmap-output\b/);
  assert.match(plan[2]!.detail, /\bweb-data\b/);
  // Caddy volumes do NOT appear in the list to remove…
  assert.doesNotMatch(plan[2]!.detail, /force-remove[^()]*\bcaddy-data\b/);
  assert.doesNotMatch(plan[2]!.detail, /force-remove[^()]*\bcaddy-config\b/);
  // …but they're called out as preserved so the user knows.
  assert.match(plan[2]!.detail, /preserves caddy-data, caddy-config/);
  // Compose down no longer wipes volumes via -v; step 3 handles them surgically.
  assert.doesNotMatch(plan[0]!.detail, /-v\b/);
  assert.match(plan[3]!.detail, /\/tmp\/beacon/);
});

test("--include-ingress-state plan wipes Caddy cert state too", () => {
  const plan = buildNukePlan("/tmp/beacon", true);
  assert.match(plan[2]!.detail, /\bcaddy-data\b/);
  assert.match(plan[2]!.detail, /\bcaddy-config\b/);
  assert.match(plan[2]!.detail, /ingress state included/);
});

test("nuke plan uses instance-scoped container names from env", () => {
  const env = new Map([
    ["MINECRAFT_CONTAINER", "survival-minecraft"],
    ["ADMIN_RPC_CONTAINER", "survival-admin-rpc"],
    ["WEB_CONTAINER", "survival-web"],
  ]);
  const plan = buildNukePlan("/tmp/beacon", false, env);

  assert.match(plan[1]!.detail, /survival-minecraft/);
  assert.match(plan[1]!.detail, /survival-admin-rpc/);
  assert.doesNotMatch(plan[1]!.detail, /\bmc-web\b/);
});

test("nuke refuses without a TTY unless --yes is passed", async () => {
  // Test process has no TTY — interactive prompt should bail before docker runs.
  const code = await silenceConsole(() =>
    nukeBeacon({ dir: "/tmp/beacon-nuke-no-tty", yes: false }),
  );
  assert.equal(code, 1);
});

test("confirm token is a short literal", () => {
  // Guardrail: anything longer/multi-word here would also need help text updates.
  assert.equal(NUKE_CONFIRM_TOKEN, "nuke");
});

test("docker rm fallback mounts the parent and removes the basename", () => {
  // Mounting the parent (not dir itself) is what lets the container remove
  // the directory entry, not just the contents. Regression for the EACCES
  // fix where container-owned files blocked the host-side rm.
  const args = buildDockerRmArgs("/home/ubuntu/.beacon");
  // The host side of the bind mount is platform-resolved ("/home/ubuntu" on
  // POSIX, "D:\home\ubuntu" under a Windows checkout), so compare through the
  // same resolution the implementation uses.
  assert.deepEqual(args, [
    "run",
    "--rm",
    "-v",
    `${path.resolve("/home/ubuntu")}:/target`,
    "alpine",
    "rm",
    "-rf",
    "/target/.beacon",
  ]);
});

test("docker rm fallback refuses to nuke filesystem root", () => {
  assert.equal(buildDockerRmArgs("/"), null);
});

async function silenceConsole<T>(fn: () => Promise<T>): Promise<T> {
  const log = console.log;
  const error = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
    console.error = error;
  }
}
