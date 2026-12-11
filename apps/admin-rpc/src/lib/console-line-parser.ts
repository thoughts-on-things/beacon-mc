// Pure parser for one `logs/latest.log` line into a console-feed row. Unlike
// chat-ingest-parser (which classifies a handful of chat/system shapes and
// drops everything else), the console feed wants *every* line — joins, plugin
// output, warnings, stack traces — so this keeps the line and just classifies
// its level and redacts player IPs. Driver logic (file I/O, rotation, cursor)
// lives in console-tail.ts.

import type { ConsoleLogLevel } from "@beacon/shared/db";

export type ParsedConsoleLine = {
  level: ConsoleLogLevel;
  message: string;
};

// `[HH:MM:SS] [<thread>/LEVEL]: <body>` (Paper; the thread name carries
// spaces, hyphens, digits, `#`) or `[LEVEL] <body>` (Pumpkin). A line that
// doesn't match (continuation lines, stack trace frames) is kept verbatim at
// info level — operators want those too.
const LOG_PREFIX =
  /^(?:\[\d{2}:\d{2}:\d{2}\]\s+\[[^\]]*\/|\[)(INFO|WARN|WARNING|ERROR|SEVERE|FATAL|DEBUG|TRACE)\]:?\s?(.*)$/;

export function parseConsoleLine(rawLine: string): ParsedConsoleLine | null {
  const line = rawLine.replace(/\r$/, "");
  if (line.trim() === "") return null;

  let level: ConsoleLogLevel = "info";
  let body = line;
  const m = LOG_PREFIX.exec(line);
  if (m) {
    level = mapLevel(m[1]!);
    body = m[2] ?? "";
  }
  return finishParsed(level, body);
}

// Strip the `[HH:MM:SS] [thread/LEVEL]:` prefix and return just the body.
// Continuation lines (stack frames) that don't match are returned verbatim.
// Shared with the RCON-output collector so both read a log line the same way.
export function logLineBody(rawLine: string): string {
  const line = rawLine.replace(/\r$/, "");
  const m = LOG_PREFIX.exec(line);
  return m ? (m[2] ?? "") : line;
}

function finishParsed(
  level: ConsoleLogLevel,
  body: string,
): ParsedConsoleLine | null {
  // RCON command output is logged with a `[Rcon]` tag. The console already
  // shows those as attributed reply rows (recovered from this same log by
  // `console.execute`), so drop them here to avoid double-printing — and to
  // keep the periodic `/help` autocomplete harvest out of the live feed.
  const trimmedBody = body.trimStart();
  if (/^\[Rcon[\]:]/i.test(trimmedBody)) return null;

  const message = redactIps(body).replace(/\s+$/, "");
  if (message.trim() === "") return null;
  return { level, message };
}

function mapLevel(token: string): ConsoleLogLevel {
  const t = token.toUpperCase();
  if (t === "WARN" || t === "WARNING") return "warn";
  if (t === "ERROR" || t === "SEVERE" || t === "FATAL") return "error";
  return "info";
}

export type ConnectionEvent = {
  mcUsername: string;
  ip: string;
  // "login" once the player actually joined; "attempt" for a connection that
  // dropped or was rejected (scanners, non-whitelisted joins).
  event: "login" | "attempt";
};

// Pull a player + connecting IP out of a raw log line, BEFORE redaction, so the
// security console can offer reveal/ban-by-IP. The address appears in two
// shapes, and IPv6 is bracketed inside the connection token:
//   - join:   `Name[/203.0.113.5:54321] logged in with entity id ...`
//   - drop:   `Name (/203.0.113.5:54321) lost connection: ...`
//             `Disconnecting Name (/203.0.113.5:54321): ...`
//   - IPv6:   `Name[/[2001:db8::1]:54321] logged in ...`
// The optional `:<port>` is consumed by the pattern, so the captured group is
// the bare host. Returns null when the line isn't a connection line or the
// server hid the IP (`(IP hidden)` under log-ips=false) — nothing to capture.
const CONNECTION_TOKEN =
  /(?:^|[\s/])(\.?[A-Za-z0-9_]{1,16})\s*[[(]\/(?:\[([0-9A-Fa-f:]+)\]|([^[\]()\s:]+))(?::\d{1,5})?[\])]/;

export function parseConnectionLine(rawLine: string): ConnectionEvent | null {
  const m = CONNECTION_TOKEN.exec(rawLine);
  if (!m) return null;
  const ip = m[2] ?? m[3]; // m[2] = bracketed IPv6, m[3] = IPv4/host
  if (!ip || !isLikelyIp(ip)) return null;
  const event = /\blogged in\b/.test(rawLine) ? "login" : "attempt";
  return { mcUsername: m[1]!, ip, event };
}

function isLikelyIp(s: string): boolean {
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(s) || s.includes(":");
}

// Strip player IP addresses before they ever reach the web. Paper logs a
// player's address on join (`Name[/203.0.113.5:54321] logged in ...`) and in a
// few admin lines; the console is admin-only but there's no reason to surface
// player IPs there. Conservative: the bracketed connection token and any bare
// IPv4 (+optional port). Version strings like `26.1.2` have only two dots, so
// the four-octet pattern never touches them.
export function redactIps(s: string): string {
  return s
    .replace(/\[\/[^\]\s]+\]/g, "[redacted]")
    .replace(/(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?/g, "[redacted]");
}
