import { test } from "node:test";
import assert from "node:assert/strict";

import type { VerbContext } from "./registry.js";
import { ban, banIp, pardon, pardonIp } from "./security.js";
import { _setServerForTests, type CommandRunner } from "../lib/server/index.js";
import { fakeServer } from "../test-support/fake-server.js";

const replyWith = (run: CommandRunner) => _setServerForTests(fakeServer(run));

function ctx(): VerbContext {
  return {
    db: {} as VerbContext["db"],
    caller: { userId: "admin", role: "admin", status: "approved" },
    requestId: "test",
  };
}

function captureCommands(): { sent: string[] } {
  const sent: string[] = [];
  replyWith(async (cmd) => {
    sent.push(cmd);
    return "Banned the player";
  });
  return { sent };
}

test("ban issues the ban command and reports success", async () => {
  const { sent } = captureCommands();
  try {
    const r = await ban.handler({ mcUsername: "Griefer", reason: "spam" }, ctx());
    assert.equal(sent[0], "ban Griefer spam");
    assert.equal(r.banned, true);
  } finally {
    _setServerForTests(null);
  }
});

test("ban strips control characters from the reason (single-line command)", async () => {
  const { sent } = captureCommands();
  try {
    await ban.handler({ mcUsername: "Griefer", reason: "spam\nstop" }, ctx());
    assert.equal(sent[0], "ban Griefer spam stop");
  } finally {
    _setServerForTests(null);
  }
});

test("ban refuses an injection-shaped username before it reaches the server", async () => {
  const { sent } = captureCommands();
  try {
    await assert.rejects(
      ban.handler({ mcUsername: "x stop" }, ctx()),
      /invalid minecraft username/,
    );
    assert.equal(sent.length, 0, "no command should reach the wire");
  } finally {
    _setServerForTests(null);
  }
});

test("banIp accepts a valid IPv4 and rejects junk", async () => {
  const { sent } = captureCommands();
  try {
    await banIp.handler({ ip: "203.0.113.5" }, ctx());
    assert.equal(sent[0], "ban-ip 203.0.113.5");

    await assert.rejects(
      banIp.handler({ ip: "999.999.0.1" }, ctx()),
      /invalid IP address/,
    );
    await assert.rejects(
      banIp.handler({ ip: "1.2.3.4; stop" }, ctx()),
      /invalid IP address/,
    );
  } finally {
    _setServerForTests(null);
  }
});

test("pardon / pardonIp issue the unban commands", async () => {
  const sent: string[] = [];
  replyWith(async (cmd) => {
    sent.push(cmd);
    return "Unbanned";
  });
  try {
    const a = await pardon.handler({ mcUsername: "Griefer" }, ctx());
    assert.equal(sent[0], "pardon Griefer");
    assert.equal(a.pardoned, true);

    const b = await pardonIp.handler({ ip: "203.0.113.5" }, ctx());
    assert.equal(sent[1], "pardon-ip 203.0.113.5");
    assert.equal(b.pardoned, true);
  } finally {
    _setServerForTests(null);
  }
});
