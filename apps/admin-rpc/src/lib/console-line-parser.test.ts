import assert from "node:assert/strict";
import { test } from "node:test";
import {
  logLineBody,
  parseConnectionLine,
  parseConsoleLine,
  redactIps,
} from "./console-line-parser.js";

test("logLineBody strips the timestamp/thread prefix, keeps continuation lines", () => {
  assert.equal(
    logLineBody("[12:00:00] [Server thread/INFO]: [Rcon: Set perm]"),
    "[Rcon: Set perm]",
  );
  // A line with no standard prefix (stack frame) is returned verbatim.
  assert.equal(logLineBody("\tat net.minecraft.Foo"), "\tat net.minecraft.Foo");
});

test("classifies the log level from the thread tag", () => {
  assert.equal(
    parseConsoleLine("[12:00:00] [Server thread/INFO]: Done (5.0s)!")?.level,
    "info",
  );
  assert.equal(
    parseConsoleLine("[12:00:00] [Server thread/WARN]: Can't keep up!")?.level,
    "warn",
  );
  assert.equal(
    parseConsoleLine("[12:00:00] [Server thread/ERROR]: Exception ticking")
      ?.level,
    "error",
  );
});

test("strips the timestamp/thread prefix, keeping the message body", () => {
  assert.equal(
    parseConsoleLine("[12:00:00] [Server thread/INFO]: alice joined the game")
      ?.message,
    "alice joined the game",
  );
});

test("keeps non-prefixed lines (stack frames) verbatim at info level", () => {
  const parsed = parseConsoleLine("\tat net.minecraft.server.Foo(Foo.java:1)");
  assert.equal(parsed?.level, "info");
  assert.equal(parsed?.message, "\tat net.minecraft.server.Foo(Foo.java:1)");
});

test("drops blank lines", () => {
  assert.equal(parseConsoleLine("   "), null);
  assert.equal(parseConsoleLine("[12:00:00] [Server thread/INFO]: "), null);
});

test("drops [Rcon] lines (shown as attributed reply rows instead)", () => {
  assert.equal(
    parseConsoleLine("[12:00:00] [Server thread/INFO]: [Rcon] hello"),
    null,
  );
  assert.equal(
    parseConsoleLine("[12:00:00] [RCON Listener #1/INFO]: [Rcon: Listening]"),
    null,
  );
});

test("redacts the player connection bracket on join lines", () => {
  const parsed = parseConsoleLine(
    "[12:00:00] [Server thread/INFO]: alice[/203.0.113.5:54321] logged in with entity id 7",
  );
  assert.equal(parsed?.message, "alice[redacted] logged in with entity id 7");
});

test("redactIps masks bare IPv4 (with optional port) but leaves versions alone", () => {
  assert.equal(redactIps("from 10.0.0.4:25565 now"), "from [redacted] now");
  assert.equal(redactIps("pinged 192.168.1.1"), "pinged [redacted]");
  // A version like 26.1.2 has only two dots — must not be redacted.
  assert.equal(redactIps("running 26.1.2"), "running 26.1.2");
});

test("parseConnectionLine captures the IP from a join line", () => {
  const c = parseConnectionLine(
    "[12:00:00] [Server thread/INFO]: alice[/203.0.113.5:54321] logged in with entity id 7",
  );
  assert.deepEqual(c, { mcUsername: "alice", ip: "203.0.113.5", event: "login" });
});

test("parseConnectionLine keeps the Floodgate prefix on a Bedrock join", () => {
  assert.deepEqual(
    parseConnectionLine(
      "[12:00:00] [Server thread/INFO]: .Pocket_Steve[/203.0.113.7:19132] logged in with entity id 9",
    ),
    { mcUsername: ".Pocket_Steve", ip: "203.0.113.7", event: "login" },
  );
});

test("parseConnectionLine captures the parens form on a drop/reject as an attempt", () => {
  assert.deepEqual(
    parseConnectionLine(
      "[12:00:00] [Server thread/INFO]: Disconnecting UGotTrolled (/198.51.100.9:11000): You are not whitelisted on this server!",
    ),
    { mcUsername: "UGotTrolled", ip: "198.51.100.9", event: "attempt" },
  );
  assert.deepEqual(
    parseConnectionLine(
      "[12:00:00] [Server thread/INFO]: MCArchive (/198.51.100.9:222) lost connection: Disconnected",
    ),
    { mcUsername: "MCArchive", ip: "198.51.100.9", event: "attempt" },
  );
});

test("parseConnectionLine normalizes a bracketed IPv6 address", () => {
  assert.deepEqual(
    parseConnectionLine(
      "[12:00:00] [Server thread/INFO]: alice[/[2001:db8::1]:54321] logged in with entity id 7",
    ),
    { mcUsername: "alice", ip: "2001:db8::1", event: "login" },
  );
});

test("parseConnectionLine ignores hidden IPs and non-connection lines", () => {
  assert.equal(
    parseConnectionLine("[12:00:00] [Server thread/INFO]: alice[IP hidden] logged in"),
    null,
  );
  assert.equal(
    parseConnectionLine("[12:00:00] [Server thread/INFO]: alice joined the game"),
    null,
  );
});

test("reads Pumpkin's bare level prefix", () => {
  assert.deepEqual(parseConsoleLine("[WARN] Chunk took too long"), {
    level: "warn",
    message: "Chunk took too long",
  });
  assert.deepEqual(parseConsoleLine("[INFO] <chat> Steve: hi"), {
    level: "info",
    message: "<chat> Steve: hi",
  });
  // Only a bracketed level counts as a prefix.
  assert.deepEqual(parseConsoleLine("INFO] stray"), { level: "info", message: "INFO] stray" });
});
