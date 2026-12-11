import { MC_PLAYER_NAME_PATTERN } from "@thoughts-on-things/beacon-minecraft/mc-identity";

// Pure parser for `logs/latest.log` lines (Paper's format, and Pumpkin's). Returns a structured
// event for the line shapes we care about and `null` for everything else
// (startup spam, plugin chatter, errors). All driver logic: file I/O,
// dedupe, rotation handling: lives in chat-ingest.ts.
//
// We cover the well-known Paper log shapes and let unmatched lines fall
// through as noise rather than mis-classify them.

// Java names and Floodgate-prefixed Bedrock names (e.g. ".Steve").
const MC_USERNAME = MC_PLAYER_NAME_PATTERN;

// The two log dialects, told apart by their INFO prefix:
//   - Paper writes `[HH:MM:SS] [<thread>/INFO]: `, where the thread name
//     carries spaces, hyphens, digits, and `#` (player chat lands on
//     `Async Chat Thread - #1`, not `Server thread`), and logs chat as
//     `<Name> message`.
//   - Pumpkin writes a bare `[INFO] ` and logs chat as `<chat> Name: message`.
// A line that isn't INFO (WARN/ERROR/DEBUG) is skipped.
const DIALECTS = [
  {
    prefix: /^\[\d{2}:\d{2}:\d{2}\]\s+\[[^\]]+\/INFO\]:\s?(?<body>.*)$/,
    chat: new RegExp(String.raw`^<(?<name>${MC_USERNAME})>\s+(?<body>.*)$`),
  },
  {
    prefix: /^\[INFO\]\s(?<body>.*)$/,
    chat: new RegExp(String.raw`^<chat>\s(?<name>${MC_USERNAME}):\s(?<body>.*)$`),
  },
] as const;

function infoLine(line: string): { dialect: (typeof DIALECTS)[number]; body: string } | null {
  for (const dialect of DIALECTS) {
    const match = dialect.prefix.exec(line);
    if (match) return { dialect, body: (match.groups!.body ?? "").trim() };
  }
  return null;
}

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
  const info = infoLine(line);
  if (!info?.body) return null;
  const { dialect, body } = info;

  const chat = dialect.chat.exec(body);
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
