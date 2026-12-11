import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLogLine, type ParsedChatEvent } from "./chat-ingest-parser.js";

function parse(line: string): ParsedChatEvent | null {
  return parseLogLine(line);
}

test("parses player chat", () => {
  const got = parse(
    "[10:00:00] [Server thread/INFO]: <Steve> hello world",
  );
  assert.deepEqual(got, { kind: "chat", mcUsername: "Steve", body: "hello world" });
});

test("parses chat from Paper's async chat thread", () => {
  // Paper logs player chat from `Async Chat Thread - #N`, not `Server thread`.
  // The thread name carries spaces, a hyphen, and a `#`: the prefix regex
  // must tolerate all of them.
  const got = parse(
    "[10:00:00] [Async Chat Thread - #1/INFO]: <Alex> hi there",
  );
  assert.deepEqual(got, { kind: "chat", mcUsername: "Alex", body: "hi there" });
});

test("treats [Server] broadcasts as system messages", () => {
  const got = parse(
    "[10:00:00] [Server thread/INFO]: [Server] welcome everyone",
  );
  assert.deepEqual(got, { kind: "broadcast", body: "welcome everyone" });
});

test("treats [Rcon] echoes as system messages", () => {
  const got = parse(
    "[10:00:00] [Server thread/INFO]: [Rcon] reload complete",
  );
  assert.deepEqual(got, { kind: "broadcast", body: "reload complete" });
});

test("parses join", () => {
  const got = parse("[10:00:00] [Server thread/INFO]: Steve joined the game");
  assert.equal(got?.kind, "join");
  if (got?.kind === "join") assert.equal(got.mcUsername, "Steve");
});

test("parses chat, join, and death from Floodgate-prefixed Bedrock players", () => {
  assert.deepEqual(
    parse("[10:00:00] [Async Chat Thread - #2/INFO]: <.Pocket_Steve> hi from my phone"),
    { kind: "chat", mcUsername: ".Pocket_Steve", body: "hi from my phone" },
  );
  const join = parse("[10:00:00] [Server thread/INFO]: .Pocket_Steve joined the game");
  assert.equal(join?.kind, "join");
  if (join?.kind === "join") assert.equal(join.mcUsername, ".Pocket_Steve");
  const death = parse("[10:00:00] [Server thread/INFO]: .Pocket_Steve fell from a high place");
  assert.equal(death?.kind, "death");
});

test("parses leave", () => {
  const got = parse("[10:00:00] [Server thread/INFO]: Steve left the game");
  assert.equal(got?.kind, "leave");
});

test("parses advancement, challenge, and goal", () => {
  const adv = parse(
    "[10:00:00] [Server thread/INFO]: Steve has made the advancement [Stone Age]",
  );
  assert.equal(adv?.kind, "advancement");
  if (adv?.kind === "advancement") {
    assert.equal(adv.verb, "advancement");
    assert.equal(adv.title, "Stone Age");
  }

  const challenge = parse(
    "[10:00:00] [Server thread/INFO]: Steve has completed the challenge [How Did We Get Here?]",
  );
  if (challenge?.kind === "advancement") {
    assert.equal(challenge.verb, "challenge");
    assert.equal(challenge.title, "How Did We Get Here?");
  } else {
    assert.fail("expected advancement");
  }

  const goal = parse(
    "[10:00:00] [Server thread/INFO]: Steve has reached the goal [Adventure]",
  );
  if (goal?.kind === "advancement") {
    assert.equal(goal.verb, "goal");
    assert.equal(goal.title, "Adventure");
  }
});

test("parses common death messages", () => {
  const cases = [
    "Steve was slain by Zombie",
    "Steve was shot by Skeleton",
    "Steve drowned",
    "Steve fell from a high place",
    "Steve blew up",
    "Steve went up in flames",
    "Steve tried to swim in lava",
    "Steve starved to death",
    "Steve suffocated in a wall",
    "Steve withered away",
    "Steve hit the ground too hard",
    "Steve was killed by Wither",
  ];
  for (const tail of cases) {
    const got = parse(`[10:00:00] [Server thread/INFO]: ${tail}`);
    assert.equal(got?.kind, "death", `expected death for: ${tail}`);
    if (got?.kind === "death") assert.equal(got.mcUsername, "Steve");
  }
});

test("ignores non-INFO levels", () => {
  assert.equal(parse("[10:00:00] [Server thread/WARN]: <Steve> hi"), null);
  assert.equal(parse("[10:00:00] [Server thread/ERROR]: <Steve> hi"), null);
});

test("ignores noisy startup lines that don't match any pattern", () => {
  assert.equal(
    parse('[10:00:00] [Server thread/INFO]: Done (4.812s)! For help, type "help"'),
    null,
  );
  assert.equal(parse("[10:00:00] [Server thread/INFO]: Saved the game"), null);
  assert.equal(
    parse("[10:00:00] [Server thread/INFO]: Stopping server"),
    null,
  );
});

test("ignores lines without the timestamped prefix", () => {
  assert.equal(parse("random output without prefix"), null);
  assert.equal(parse(""), null);
});

test("trims trailing \\r so CRLF logs parse the same", () => {
  const got = parse("[10:00:00] [Server thread/INFO]: <Steve> hi\r");
  assert.deepEqual(got, { kind: "chat", mcUsername: "Steve", body: "hi" });
});

test("does not classify lines starting with an invalid username", () => {
  // "BS" is too short (3-char minimum) so this isn't a valid death-attributed line.
  assert.equal(
    parse("[10:00:00] [Server thread/INFO]: BS was slain by Zombie"),
    null,
  );
});

test("does not classify random verbs as death", () => {
  assert.equal(
    parse("[10:00:00] [Server thread/INFO]: Steve walked the dog"),
    null,
  );
  assert.equal(
    parse("[10:00:00] [Server thread/INFO]: Steve sang a song"),
    null,
  );
});

test("chat with leading [Server] inside angle-brackets is still chat", () => {
  // A player whose name is "Server" technically can't exist (admins, etc.), but
  // the parser should not confuse `<X> [Server]-ish` with the broadcast form.
  const got = parse(
    "[10:00:00] [Server thread/INFO]: <Steve> [Server] should I do this?",
  );
  assert.deepEqual(got, {
    kind: "chat",
    mcUsername: "Steve",
    body: "[Server] should I do this?",
  });
});

test("reads Pumpkin's log dialect", () => {
  assert.deepEqual(parse("[INFO] <chat> Steve: hello there"), {
    kind: "chat",
    mcUsername: "Steve",
    body: "hello there",
  });
  assert.deepEqual(parse("[INFO] Steve joined the game"), {
    kind: "join",
    mcUsername: "Steve",
    body: "Steve joined the game",
  });
  assert.deepEqual(parse("[INFO] Steve left the game"), {
    kind: "leave",
    mcUsername: "Steve",
    body: "Steve left the game",
  });
  assert.equal(parse("[WARN] <chat> Steve: not info"), null);
  assert.equal(parse("[INFO] Starting worlds"), null);
});
