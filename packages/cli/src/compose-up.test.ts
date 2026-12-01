import assert from "node:assert/strict";
import test from "node:test";

import {
  composeUpPlanFor,
  composeUpPreservingMinecraft,
  isMinecraftBeaconManaged,
  listComposeServices,
  planComposeUp,
} from "./compose-up.js";
import type { ComposeRunner } from "./compose-up.js";

const SERVICES = ["minecraft", "admin-rpc", "web", "atlas"];

test("plain up when the minecraft container is compose-pristine", () => {
  const plan = planComposeUp({
    composeOptions: {},
    services: SERVICES,
    minecraftManaged: false,
  });
  assert.equal(plan.preservedMinecraft, false);
  assert.equal(plan.commands.length, 1);
  assert.deepEqual(plan.commands[0]!.slice(-2), ["up", "-d"]);
});

test("managed minecraft is started with --no-recreate and excluded from the stack up", () => {
  const plan = planComposeUp({
    composeOptions: {},
    services: SERVICES,
    minecraftManaged: true,
  });
  assert.equal(plan.preservedMinecraft, true);
  assert.equal(plan.commands.length, 2);
  const [mc, rest] = plan.commands;
  assert.deepEqual(mc!.slice(-4), ["up", "-d", "--no-recreate", "minecraft"]);
  // The rest must run --no-deps so compose can't recreate minecraft as a
  // dependency of admin-rpc/web — that's the loadout-revert bug.
  assert.ok(rest!.includes("--no-deps"));
  assert.ok(!rest!.slice(rest!.indexOf("--no-deps")).includes("minecraft"));
  for (const svc of ["admin-rpc", "web", "atlas"]) {
    assert.ok(rest!.includes(svc));
  }
});

test("force-recreate applies to the other services, never to minecraft", () => {
  const plan = planComposeUp({
    composeOptions: {},
    services: SERVICES,
    minecraftManaged: true,
    forceRecreate: true,
  });
  const [mc, rest] = plan.commands;
  assert.ok(!mc!.includes("--force-recreate"));
  assert.ok(rest!.includes("--force-recreate"));
});

test("managed + unknown service list protects minecraft, never reverts it to .env", () => {
  const plan = planComposeUp({
    composeOptions: {},
    services: null,
    minecraftManaged: true,
  });
  // The fail-open must NOT be a destructive plain `up -d` (that would rebuild
  // the managed container from .env and revert the loadout). Protect minecraft
  // with --no-recreate, then bring the rest up recreating nothing.
  assert.equal(plan.preservedMinecraft, true);
  assert.equal(plan.servicesUnknown, true);
  assert.equal(plan.commands.length, 2);
  assert.deepEqual(plan.commands[0]!.slice(-4), [
    "up",
    "-d",
    "--no-recreate",
    "minecraft",
  ]);
  assert.deepEqual(plan.commands[1]!.slice(-3), ["up", "-d", "--no-recreate"]);
  // No command may force-recreate (that would rebuild minecraft from .env).
  for (const cmd of plan.commands) assert.ok(!cmd.includes("--force-recreate"));
});

test("an unmanaged (pristine) container still takes the plain up", () => {
  const plan = planComposeUp({
    composeOptions: {},
    services: null,
    minecraftManaged: false,
  });
  assert.equal(plan.preservedMinecraft, false);
  assert.equal(plan.commands.length, 1);
});

test("projects without a minecraft service keep the plain up", () => {
  const plan = planComposeUp({
    composeOptions: {},
    services: ["web", "atlas"],
    minecraftManaged: true,
  });
  assert.equal(plan.preservedMinecraft, false);
});

function runnerOf(
  handler: (command: string, args: string[]) => { code: number; stdout: string },
): ComposeRunner {
  return async (command, args) => {
    const { code, stdout } = handler(command, args);
    return { code, stdout, stderr: "" };
  };
}

test("isMinecraftBeaconManaged reads the container label", async () => {
  const managed = runnerOf(() => ({
    code: 0,
    stdout: '{"sh.beacon.managed":"true","com.docker.compose.project":"x"}\n',
  }));
  assert.equal(await isMinecraftBeaconManaged("minecraft", managed), true);

  const pristine = runnerOf(() => ({
    code: 0,
    stdout: '{"com.docker.compose.project":"x"}\n',
  }));
  assert.equal(await isMinecraftBeaconManaged("minecraft", pristine), false);

  const absent = runnerOf(() => ({ code: 1, stdout: "" }));
  assert.equal(await isMinecraftBeaconManaged("minecraft", absent), false);
});

test("listComposeServices parses one service per line", async () => {
  const runner = runnerOf((_, args) => {
    assert.equal(args[0], "compose");
    assert.deepEqual(args.slice(-2), ["config", "--services"]);
    return { code: 0, stdout: "minecraft\nadmin-rpc\nweb\n" };
  });
  assert.deepEqual(await listComposeServices("/p", {}, runner), [
    "minecraft",
    "admin-rpc",
    "web",
  ]);
});

test("composeUpPlanFor honours a custom MINECRAFT_CONTAINER name", async () => {
  const inspected: string[] = [];
  const runner = runnerOf((_, args) => {
    if (args[0] === "inspect") {
      inspected.push(args[args.length - 1]!);
      return { code: 0, stdout: '{"sh.beacon.managed":"true"}' };
    }
    return { code: 0, stdout: "minecraft\nweb\n" };
  });
  const plan = await composeUpPlanFor({
    dir: "/p",
    composeOptions: {},
    containerName: "mc-survival",
    runner,
  });
  assert.deepEqual(inspected, ["mc-survival"]);
  assert.equal(plan.preservedMinecraft, true);
});

test("composeUpPreservingMinecraft stops at the first failing command", async () => {
  const calls: string[][] = [];
  const runner = runnerOf((_, args) => {
    if (args[0] === "inspect") return { code: 0, stdout: '{"sh.beacon.managed":"true"}' };
    if (args.includes("config")) return { code: 0, stdout: SERVICES.join("\n") };
    calls.push(args);
    // First up (minecraft) fails: the stack up must not run.
    return { code: 7, stdout: "" };
  });
  const result = await composeUpPreservingMinecraft({
    dir: "/p",
    composeOptions: {},
    runner,
  });
  assert.equal(result.code, 7);
  assert.equal(calls.length, 1);
});
