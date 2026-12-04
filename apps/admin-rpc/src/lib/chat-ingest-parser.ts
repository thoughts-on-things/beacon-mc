import { MC_PLAYER_NAME_PATTERN } from "@thoughts-on-things/beacon-minecraft/mc-identity";

// Pure parser for Paper's `logs/latest.log` lines. Returns a structured
// event for the line shapes we care about and `null` for everything else
// (startup spam, plugin chatter, errors). All driver logic: file I/O,
// dedupe, rotation handling: lives in chat-ingest.ts.
//
// We cover the well-known Paper log shapes and let unmatched lines fall
// through as noise rather than mis-classify them.

// Java names and Floodgate-prefixed Bedrock names (e.g. ".Steve").
const MC_USERNAME = MC_PLAYER_NAME_PATTERN;

// Strip the leading `[HH:MM:SS] [<thread>/INFO]:` prefix that Paper writes on
// every log line. The thread name carries spaces, hyphens, digits, and `#` —
// player chat lands on `Async Chat Thread - #1`, not `Server thread`. Returns
// null when the line isn't an INFO line; anything non-INFO (WARN/ERROR/DEBUG)
// is skipped.
const LOG_PREFIX = new RegExp(
  String.raw`^\[\d{2}:\d{2}:\d{2}\]\s+\[[^\]]+\/INFO\]:\s?(?<body>.*)$`,
);

const CHAT_LINE = new RegExp(
  String.raw`^<(?<name>${MC_USERNAME})>\s+(?<body>.*)$`,
);

const SERVER_BROADCAST = /^\[(?:Server|Rcon)\]\s+(?<body>.+)$/;

const JOIN_LINE = new RegExp(
  String.raw`^(?<name>${MC_USERNAME})\s+joined the game\s*$`,
);
const LEAVE_LINE = new RegExp(
  String.raw`^(?<name>${MC_USERNAME})\s+left the game\s*$`,
);

const ADVANCEMENT_LINE = new RegExp(
  String.raw`^(?<name>${MC_USERNAME})\s+has\s+(?<verb>made the advancement|completed the challenge|reached the goal)\s+\[(?<title>[^\]]+)\]\s*$`,
);

// Curated death-verb prefixes. Order doesn't matter; we anchor with
// `<username> ` and the verb starts immediately after.
const DEATH_VERBS = [
  "was slain",
  "was shot",
  "was pricked",
  "was squashed",
  "was fireballed",
  "was stung",
  "was struck",
  "was pummeled",
  "was skewered",
  "was impaled",
  "was poked",
  "was roasted",
  "was burned",
  "was burnt",
  "was frozen",
  "was killed",
  "was doomed",
  "was blown up",
  "was squished",
  "was crushed",
  "went up in flames",
  "walked into",
  "tried to swim in lava",
  "blew up",
  "hit the ground",
  "fell from",
  "fell off",
  "fell out",
  "fell into",
  "fell while",
  "fell too far",
  "fell",
  "drowned",
  "starved to death",
  "starved",
  "suffocated",
  "withered away",
  "withered",
  "froze to death",
  "didn't want to live",
  "died",
  "experienced kinetic energy",
];

const DEATH_LINE = new RegExp(
  String.raw`^(?<name>${MC_USERNAME})\s+(?<verb>${DEATH_VERBS
    .map((v) => v.replace(/ /g, "\\s+"))
    .join("|")})\b(?<rest>.*)$`,
);

export type ParsedChatEvent =
  | {
      kind: "chat";
      mcUsername: string;
      body: string;
    }
  | {
      kind: "broadcast";
      body: string;
    }
  | {
      kind: "join" | "leave";
      mcUsername: string;
      body: string;
    }
  | {
      kind: "advancement";
      mcUsername: string;
      verb: "advancement" | "challenge" | "goal";
      title: string;
      body: string;
    }
  | {
      kind: "death";
      mcUsername: string;
      body: string;
    };

export function parseLogLine(rawLine: string): ParsedChatEvent | null {
  const line = rawLine.replace(/\r$/, "");
  const prefix = LOG_PREFIX.exec(line);
  if (!prefix) return null;
  const body = (prefix.groups!.body ?? "").trim();
  if (!body) return null;

  const chat = CHAT_LINE.exec(body);
  if (chat) {
    const text = chat.groups!.body!.trim();
    if (!text) return null;
    return { kind: "chat", mcUsername: chat.groups!.name!, body: text };
  }

  const broadcast = SERVER_BROADCAST.exec(body);
  if (broadcast) {
    return { kind: "broadcast", body: broadcast.groups!.body!.trim() };
  }

  const join = JOIN_LINE.exec(body);
  if (join) {
    return { kind: "join", mcUsername: join.groups!.name!, body };
  }
  const leave = LEAVE_LINE.exec(body);
  if (leave) {
    return { kind: "leave", mcUsername: leave.groups!.name!, body };
  }

  const adv = ADVANCEMENT_LINE.exec(body);
  if (adv) {
    const verbWord = adv.groups!.verb!;
    const verb: "advancement" | "challenge" | "goal" =
      verbWord.includes("challenge")
        ? "challenge"
        : verbWord.includes("goal")
          ? "goal"
          : "advancement";
    return {
      kind: "advancement",
      mcUsername: adv.groups!.name!,
      verb,
      title: adv.groups!.title!,
      body,
    };
  }

  const death = DEATH_LINE.exec(body);
  if (death) {
    return { kind: "death", mcUsername: death.groups!.name!, body };
  }

  return null;
}
