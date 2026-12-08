import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { desc } from "drizzle-orm";
import { mcPlayerConnection } from "@beacon/shared/db";
import { getManagedEnv } from "@beacon/shared/managed-env-service";

import { converged, gameServer } from "../lib/server/index.js";
import { getReleaseStatus } from "../lib/releases.js";
import { loaderUsesPaperGlobalConfig } from "../lib/paper-hardening.js";
import {
  getNetworkHardeningApplied,
  isNetworkHardeningEnabled,
  setNetworkHardeningEnabled,
} from "../lib/security-config.js";
import { getExecutor } from "../lib/operations-executor-singleton.js";
import { defineVerb } from "./registry.js";

function envFlag(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value.trim() === "") return fallback;
  return value.trim().toUpperCase() !== "FALSE";
}

type Check = {
  id: string;
  title: string;
  status: "pass" | "warn" | "risk" | "info";
  detail: string;
  hint: string | null;
};

export const posture = defineVerb("security.posture", async (_args, ctx) => {
  const env = getManagedEnv(ctx.db);
  // Identity/access are Beacon-enforced invariants (server-env-spec), so they
  // are effectively always on; report them so the operator can see it.
  const onlineMode = true;
  const whitelistEnforced = true;
  const stealth = !envFlag(env.ENABLE_STATUS, true);
  const queryEnabled = envFlag(env.ENABLE_QUERY, false);
  const ipLoggingEnabled = envFlag(env.LOG_IPS, true);
  const networkHardening = isNetworkHardeningEnabled(ctx.db);
  const paperFamily = loaderUsesPaperGlobalConfig(env);
  // Applied != desired ⇒ the profile hasn't been written to paper-global.yml
  // yet (fresh server, or a toggle whose recreate hasn't run). Don't claim it's
  // in effect until a recreate has reconciled the file.
  const networkHardeningApplied = getNetworkHardeningApplied(ctx.db) ?? false;
  const networkHardeningPending =
    paperFamily && networkHardeningApplied !== networkHardening;
  const serverVersion = env.VERSION?.trim() || null;

  const release = await getReleaseStatus().catch(() => null);
  const beacon = {
    current: release?.current ?? null,
    latest: release?.latest ?? null,
    tracking: release?.tracking ?? ("latest" as const),
    updateAvailable: release?.updateAvailable ?? false,
  };

  const checks: Check[] = [
    {
      id: "online-mode",
      title: "Online mode",
      status: "pass",
      detail:
        "Mojang authentication verifies every player — usernames can't be spoofed. Enforced by Beacon.",
      hint: null,
    },
    {
      id: "whitelist",
      title: "Whitelist enforced",
      status: "pass",
      detail:
        "Only approved players can join; non-whitelisted accounts are rejected at login. Enforced by Beacon.",
      hint: null,
    },
    {
      id: "rcon",
      title: "RCON not exposed",
      status: "pass",
      detail:
        "The RCON control port lives on the internal Docker network only — never published to the host.",
      hint: null,
    },
    {
      id: "stealth",
      title: stealth ? "Stealth mode on" : "Discoverable",
      status: stealth ? "pass" : "info",
      detail: stealth
        ? "The server doesn't answer status pings, so scanners and server-list crawlers can't fingerprint it. Beacon still tracks online status and player counts through its own connection to the server, so your dashboard and Atlas listing stay accurate."
        : "The server replies to status pings, so it appears in server lists and to internet scanners. Friends can still join either way.",
      hint: stealth ? null : "Turn on Stealth mode to drop off scanner radar.",
    },
    {
      id: "query",
      title: queryEnabled ? "Query protocol on" : "Query protocol off",
      status: queryEnabled ? "warn" : "pass",
      detail: queryEnabled
        ? "The GameSpy query protocol is enabled — it leaks the live player list and is a scanner enumeration vector."
        : "The GameSpy query protocol is disabled.",
      hint: queryEnabled ? "Set ENABLE_QUERY=FALSE in Server config." : null,
    },
    {
      id: "network-hardening",
      title: "Network hardening",
      status: !paperFamily
        ? "info"
        : networkHardeningPending
          ? "warn"
          : networkHardening
            ? "pass"
            : "warn",
      detail: !paperFamily
        ? "Network hardening applies to Paper-family servers; this loader has no paper-global.yml."
        : networkHardeningPending
          ? `Network hardening is ${networkHardening ? "on" : "off"} but not yet written to paper-global.yml — it takes effect on the next server restart.`
          : networkHardening
            ? "Paper's anti-DoS packet & spam limiters are enforced and the connection throttle is tightened."
            : "Beacon isn't enforcing Paper's anti-DoS limits — a flood or packet-spam crash is easier to land.",
      hint: networkHardeningPending
        ? "Restart the server to apply."
        : paperFamily && !networkHardening
          ? "Enable network hardening."
          : null,
    },
    {
      id: "ip-logging",
      title: ipLoggingEnabled ? "Connection logging on" : "Connection logging off",
      status: ipLoggingEnabled ? "pass" : "info",
      detail: ipLoggingEnabled
        ? "Connection IPs are captured server-side for the admin-only reveal/ban tools and redacted from the shared console."
        : "Player IPs aren't logged, so reveal/ban-by-IP has no addresses to act on. Banning by player still works.",
      hint: ipLoggingEnabled
        ? null
        : "Set LOG_IPS=TRUE in Server config to capture connection IPs.",
    },
    {
      id: "beacon-version",
      title: beacon.updateAvailable ? "Beacon update available" : "Beacon up to date",
      status: beacon.updateAvailable ? "warn" : release ? "pass" : "info",
      detail: beacon.updateAvailable
        ? `Beacon ${beacon.current ?? "?"} is behind ${beacon.latest ?? "?"}. Updates patch crash/exploit fixes.`
        : release
          ? "Running the latest released Beacon (which tracks the current Paper build)."
          : "Couldn't reach the release feed to check for updates.",
      hint: beacon.updateAvailable ? "Apply it from the Updates page." : null,
    },
  ];

  return {
    generatedAt: Date.now(),
    onlineMode,
    whitelistEnforced,
    stealth,
    queryEnabled,
    ipLoggingEnabled,
    networkHardening,
    networkHardeningPending,
    rconExposed: false,
    serverVersion,
    beacon,
    checks,
  };
});

export const connections = defineVerb(
  "security.connections",
  async ({ limit }, ctx) => {
    const env = getManagedEnv(ctx.db);
    const ipLoggingEnabled = envFlag(env.LOG_IPS, true);
    const rows = ctx.db
      .select()
      .from(mcPlayerConnection)
      .orderBy(desc(mcPlayerConnection.lastSeenAt))
      .limit(limit ?? 50)
      .all();
    return {
      ipLoggingEnabled,
      connections: rows.map((r) => ({
        mcUsername: r.mcUsername,
        ip: r.ip,
        lastEvent: r.lastEvent,
        seenCount: r.seenCount,
        firstSeenAt: r.firstSeenAt.getTime(),
        lastSeenAt: r.lastSeenAt.getTime(),
      })),
    };
  },
);

// Reads the server's authoritative ban files directly (flushed immediately by
// Minecraft on every ban), so this works even when the server is down and needs
// no fragile parsing of `/banlist` console text.
export const banlist = defineVerb("security.banlist", async () => {
  const dir = process.env.DATA_DIR ?? "/mc-data";
  const players = await readBanField(join(dir, "banned-players.json"), "name");
  const ips = await readBanField(join(dir, "banned-ips.json"), "ip");
  return { serverReachable: true, players, ips };
});

async function readBanField(
  file: string,
  field: "name" | "ip",
): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return []; // no file yet = no bans
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((e) =>
        e && typeof e === "object"
          ? (e as Record<string, unknown>)[field]
          : null,
      )
      .filter((v): v is string => typeof v === "string" && v.length > 0);
  } catch {
    return [];
  }
}

// Ban / pardon go straight to the server, which owns the ban lists. "Already
// banned" still counts as banned; a pardon reports whether it lifted a ban.
export const ban = defineVerb("security.ban", async ({ mcUsername, reason }) => {
  const outcome = await gameServer().control.bans.ban(mcUsername, reason);
  return { banned: converged(outcome), message: outcome.message };
});

export const pardon = defineVerb("security.pardon", async ({ mcUsername }) => {
  const outcome = await gameServer().control.bans.pardon(mcUsername);
  return { pardoned: outcome.status === "changed", message: outcome.message };
});

export const banIp = defineVerb("security.banIp", async ({ ip, reason }) => {
  const outcome = await gameServer().control.bans.banIp(ip, reason);
  return { banned: converged(outcome), message: outcome.message };
});

export const pardonIp = defineVerb("security.pardonIp", async ({ ip }) => {
  const outcome = await gameServer().control.bans.pardonIp(ip);
  return { pardoned: outcome.status === "changed", message: outcome.message };
});

export const setNetworkHardening = defineVerb(
  "security.setNetworkHardening",
  async ({ enabled }, ctx) => {
    // Enqueue FIRST: if a recreate can't be accepted (e.g. an upgrade is in
    // progress, which throws), we must not flip the desired setting. `force`
    // bypasses the env no-op gate since the toggle doesn't change container env.
    // The recreate's stopped-window writer reads the setting we persist next and
    // records the APPLIED state — so the posture stays honest even if this
    // coalesces into an already-running op or that op fails before the write.
    const result = getExecutor().enqueue(
      "lifecycle.recreate",
      {
        reason: `network hardening ${enabled ? "enabled" : "disabled"}`,
        envOverrides: {},
        force: true,
      },
      { requestedByUserId: ctx.caller.userId, requestId: ctx.requestId },
    );
    setNetworkHardeningEnabled(ctx.db, enabled);
    return {
      enabled,
      operationId: result.id,
      alreadyRunning: result.alreadyRunning,
    };
  },
);
