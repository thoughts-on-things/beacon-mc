import assert from "node:assert/strict";
import { test } from "node:test";
import { customCommandSchema } from "@beacon/shared/game-command-service";
import { buildCustomCommand } from "./game-commands/custom-commands.js";
import type { GameCommandContext } from "./game-commands/types.js";
import type { TextComponentObject } from "./server/index.js";

// A stub context that records the RCON commands and replies a custom command
// produces, without a real server or DB.
function stubContext() {
  const execCalls: string[] = [];
  const replies: TextComponentObject[][] = [];
  const ctx: GameCommandContext = {
    db: null as never,
    player: {
      mcUsername: "Steve",
      userId: "u-steve",
      role: "player",
      displayName: "Steve",
      location: async () => null,
    },
    runCommand: async (command) => {
      execCalls.push(command);
      return "";
    },
    publicUrl: null,
    prefix: "!",
    commands: [],
    reply: async (parts) => {
      replies.push(parts);
    },
  };
  return { ctx, execCalls, replies };
}

test("substitutes validated params and the caller into the template", async () => {
  const def = customCommandSchema.parse({
    name: "spawn",
    summary: "Teleport to a named place",
    minRole: "player",
    params: [{ name: "dest", type: "enum", options: ["hub", "market"] }],
    template: "tp {player} {dest}",
    response: "Sent to {dest}.",
  });
  const cmd = buildCustomCommand(def);
  const { ctx, execCalls, replies } = stubContext();

  const outcome = await cmd.execute(ctx, "hub");
  assert.equal(outcome.status, "ok");
  assert.deepEqual(execCalls, ["tp Steve hub"]);
  assert.equal(replies.length, 1);
});

test("rejects an out-of-enum value without running anything", async () => {
  const def = customCommandSchema.parse({
    name: "spawn",
    summary: "x",
    minRole: "player",
    params: [{ name: "dest", type: "enum", options: ["hub", "market"] }],
    template: "tp {player} {dest}",
  });
  const cmd = buildCustomCommand(def);
  const { ctx, execCalls } = stubContext();

  const outcome = await cmd.execute(ctx, "nether");
  assert.equal(outcome.status, "usage");
  assert.deepEqual(execCalls, []); // never touched the server
});

test("a command-injection attempt in a player param can't reach RCON", async () => {
  const def = customCommandSchema.parse({
    name: "kick",
    summary: "x",
    minRole: "admin",
    params: [{ name: "who", type: "player" }],
    template: "kick {who}",
  });
  const cmd = buildCustomCommand(def);
  const { ctx, execCalls } = stubContext();

  // Whether passed as one token or with a space, the value never validates as a
  // username, so no RCON command is ever built.
  assert.equal((await cmd.execute(ctx, "Bad;deop")).status, "usage");
  assert.equal((await cmd.execute(ctx, '"Bad deop"')).status, "usage");
  assert.deepEqual(execCalls, []);
});

test("surplus arguments are a usage error", async () => {
  const def = customCommandSchema.parse({
    name: "spawn",
    summary: "x",
    minRole: "player",
    params: [{ name: "dest", type: "enum", options: ["hub"] }],
    template: "tp {player} {dest}",
  });
  const cmd = buildCustomCommand(def);
  const { ctx, execCalls } = stubContext();
  const outcome = await cmd.execute(ctx, "hub extra");
  assert.equal(outcome.status, "usage");
  assert.deepEqual(execCalls, []);
});
