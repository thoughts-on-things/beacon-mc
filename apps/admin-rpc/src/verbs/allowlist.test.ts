import assert from "node:assert/strict";
import { test } from "node:test";
import type { VerbContext } from "./registry.js";
import {
  _resetRconExecForTests,
  _setRconExecForTests,
  add,
  list,
  remove,
} from "./allowlist.js";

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
  _setRconExecForTests(async () => "Added alice to the whitelist");
  try {
    const result = await add.handler({ mcUsername: "alice" }, ctx());
    assert.equal(result.added, true);
  } finally {
    _resetRconExecForTests();
  }
});

test("add reports failure when Paper could not resolve the name", async () => {
  _setRconExecForTests(async () => "That player does not exist");
  try {
    const result = await add.handler({ mcUsername: "nope123" }, ctx());
    assert.equal(result.added, false);
  } finally {
    _resetRconExecForTests();
  }
});

test("add refuses a username with command-injection characters before hitting RCON", async () => {
  let sent: string | null = null;
  _setRconExecForTests(async (cmd) => {
    sent = cmd;
    return "Added";
  });
  try {
    await assert.rejects(
      add.handler({ mcUsername: "alice; stop" }, ctx()),
      /invalid minecraft username/,
    );
    assert.equal(sent, null, "no RCON command should reach the wire");
  } finally {
    _resetRconExecForTests();
  }
});

test("remove refuses a username with whitespace before hitting RCON", async () => {
  let sent: string | null = null;
  _setRconExecForTests(async (cmd) => {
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
    _resetRconExecForTests();
  }
});

test("remove reports success when Paper confirms the removal", async () => {
  _setRconExecForTests(async () => "Removed alice from the whitelist");
  try {
    const result = await remove.handler({ mcUsername: "alice" }, ctx());
    assert.equal(result.removed, true);
  } finally {
    _resetRconExecForTests();
  }
});

test("list parses Paper's whitelist reply into names", async () => {
  _setRconExecForTests(
    async () => "There are 3 whitelisted player(s): alice, bob, carol",
  );
  try {
    const result = await list.handler({}, ctx());
    assert.deepEqual(result.names, ["alice", "bob", "carol"]);
  } finally {
    _resetRconExecForTests();
  }
});

test("list returns an empty array when nobody is whitelisted", async () => {
  _setRconExecForTests(async () => "There are no whitelisted players");
  try {
    const result = await list.handler({}, ctx());
    assert.deepEqual(result.names, []);
  } finally {
    _resetRconExecForTests();
  }
});
