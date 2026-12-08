import assert from "node:assert/strict";
import { test } from "node:test";
import type { VerbContext } from "./registry.js";
import { add, list, remove } from "./allowlist.js";
import { _setServerForTests, type CommandRunner } from "../lib/server/index.js";
import { fakeServer } from "../test-support/fake-server.js";

const replyWith = (run: CommandRunner) => _setServerForTests(fakeServer(run));

function ctx(): VerbContext {
  return {
    db: {} as VerbContext["db"],
    caller: {
      userId: "admin",
      role: "admin",
      status: "approved",
    },
    requestId: "test-request",
  };
}

test("add reports success when Paper confirms the addition", async () => {
  replyWith(async () => "Added alice to the whitelist");
  try {
    const result = await add.handler({ mcUsername: "alice" }, ctx());
    assert.equal(result.added, true);
  } finally {
    _setServerForTests(null);
  }
});

test("add reports failure when Paper could not resolve the name", async () => {
  replyWith(async () => "That player does not exist");
  try {
    const result = await add.handler({ mcUsername: "nope123" }, ctx());
    assert.equal(result.added, false);
  } finally {
    _setServerForTests(null);
  }
});

test("add refuses a username with command-injection characters before it reaches the server", async () => {
  let sent: string | null = null;
  replyWith(async (cmd) => {
    sent = cmd;
    return "Added";
  });
  try {
    await assert.rejects(
      add.handler({ mcUsername: "alice; stop" }, ctx()),
      /invalid minecraft username/,
    );
    assert.equal(sent, null, "no command should reach the wire");
  } finally {
    _setServerForTests(null);
  }
});

test("remove refuses a username with whitespace before it reaches the server", async () => {
  let sent: string | null = null;
  replyWith(async (cmd) => {
    sent = cmd;
    return "Removed";
  });
  try {
    await assert.rejects(
      remove.handler({ mcUsername: "alice bob" }, ctx()),
      /invalid minecraft username/,
    );
    assert.equal(sent, null);
  } finally {
    _setServerForTests(null);
  }
});

test("remove reports success when Paper confirms the removal", async () => {
  replyWith(async () => "Removed alice from the whitelist");
  try {
    const result = await remove.handler({ mcUsername: "alice" }, ctx());
    assert.equal(result.removed, true);
  } finally {
    _setServerForTests(null);
  }
});

test("list parses Paper's whitelist reply into names", async () => {
  replyWith(
    async () => "There are 3 whitelisted player(s): alice, bob, carol",
  );
  try {
    const result = await list.handler({}, ctx());
    assert.deepEqual(result.names, ["alice", "bob", "carol"]);
  } finally {
    _setServerForTests(null);
  }
});

test("list returns an empty array when nobody is whitelisted", async () => {
  replyWith(async () => "There are no whitelisted players");
  try {
    const result = await list.handler({}, ctx());
    assert.deepEqual(result.names, []);
  } finally {
    _setServerForTests(null);
  }
});
