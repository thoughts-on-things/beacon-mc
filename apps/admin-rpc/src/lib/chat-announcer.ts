// Periodic in-game Beacon nudge. Runs inside admin-rpc because it is the
// service that talks to the game server; web never gets that capability.

import {
  DEFAULT_CHAT_ANNOUNCER_CONFIG,
  getChatAnnouncerConfig,
  type ChatAnnouncerConfig,
  type ChatAnnouncerDb,
} from "@beacon/shared/chat-announcer-service";
import { getGameCommandConfig } from "@beacon/shared/game-command-service";
import {
  gameServer,
  type ServerConnection,
  type TextComponentObject,
} from "./server/index.js";
import { liveLoaderSupports } from "./live-container-env.js";
import { readTps } from "./server/tick-metrics.js";
import { isSmartSleepActive } from "./smart-sleep.js";

const TICK_MS = 60 * 1000;
const BOOT_TICK_MS = 60 * 1000;

export type ChatAnnouncer = {
  runOnce: () => Promise<ChatAnnouncementResult>;
  stop: () => void;
};

export type ChatAnnouncementResult =
  | { sent: true; online: number; max: number | null }
  | {
      sent: false;
      reason:
        | "disabled"
        | "not-due"
        | "missing-url"
        | "invalid-url"
        | "offline"
        | "busy"
        | "server-unavailable";
    };

export type StartChatAnnouncerOptions = {
  db?: ChatAnnouncerDb;
  publicUrl?: string | null;
  tickMs?: number;
  initialDelayMs?: number;
  /** Defaults to the live server connection. */
  server?: ServerConnection;
  fetchVersion?: () => Promise<string | null>;
  getConfig?: () => ChatAnnouncerConfig;
  now?: () => number;
  onError?: (err: unknown) => void;
};

type PlayerCounts = {
  online: number;
  max: number | null;
};

export function startChatAnnouncer(
  opts: StartChatAnnouncerOptions = {},
): ChatAnnouncer {
  const tickMs = opts.tickMs ?? TICK_MS;
  const initialDelayMs = opts.initialDelayMs ?? BOOT_TICK_MS;
  const now = opts.now ?? (() => Date.now());
  const onError = opts.onError ?? defaultOnError;
  const fetchVersion = opts.fetchVersion ?? fetchMinecraftVersion;
  const getConfig = opts.getConfig ?? (() =>
    opts.db ? getChatAnnouncerConfig(opts.db) : DEFAULT_CHAT_ANNOUNCER_CONFIG);

  let stopped = false;
  let running = false;
  let lastSentAt = 0;

  const runOnce = async (): Promise<ChatAnnouncementResult> => {
    if (running) {
      return { sent: false as const, reason: "busy" as const };
    }
    running = true;
    try {
      const config = getConfig();
      const result = await runChatAnnouncementTick({
        publicUrl: opts.publicUrl ?? process.env.PUBLIC_APP_URL ?? null,
        server: opts.server ?? gameServer(),
        fetchVersion,
        config,
        commandHint: resolveCommandHint(config),
        lastSentAt,
        nowMs: now(),
        tickMetrics: () => liveLoaderSupports("tickMetrics"),
      });
      if (result.sent) lastSentAt = now();
      return result;
    } finally {
      running = false;
    }
  };

  // The help hint shown in the announcement, or null. Gated on the operator's
  // `announceCommands` toggle AND the command system being enabled — no point
  // advertising `!help` when commands are off.
  function resolveCommandHint(config: ChatAnnouncerConfig): string | null {
    if (!config.announceCommands || !opts.db) return null;
    const game = getGameCommandConfig(opts.db);
    return game.enabled ? `${game.prefix}help` : null;
  }

  const tick = () => {
    if (stopped || isSmartSleepActive()) return;
    void runOnce().catch(onError);
  };

  const bootTimer = setTimeout(tick, initialDelayMs);
  const interval = setInterval(tick, tickMs);
  bootTimer.unref?.();
  interval.unref?.();

  return {
    runOnce,
    stop: () => {
      stopped = true;
      clearTimeout(bootTimer);
      clearInterval(interval);
    },
  };
}

export async function runChatAnnouncementTick(opts: {
  publicUrl: string | null;
  server: ServerConnection;
  fetchVersion?: () => Promise<string | null>;
  config?: ChatAnnouncerConfig;
  // Already-resolved help invocation (e.g. "!help") to append as a command
  // discovery hint, or null/absent to omit it. The gating (operator toggle +
  // command system enabled) is the caller's job.
  commandHint?: string | null;
  lastSentAt?: number;
  nowMs?: number;
  // Whether `tps` (a Paper command) is worth asking. Defaults to true.
  tickMetrics?: () => Promise<boolean>;
}): Promise<ChatAnnouncementResult> {
  const config = opts.config ?? DEFAULT_CHAT_ANNOUNCER_CONFIG;
  if (!config.enabled) return { sent: false, reason: "disabled" };
  const nowMs = opts.nowMs ?? Date.now();
  const lastSentAt = opts.lastSentAt ?? 0;
  if (lastSentAt > 0 && nowMs - lastSentAt < config.intervalMinutes * 60_000) {
    return { sent: false, reason: "not-due" };
  }

  const urlResult = normalizePublicUrl(opts.publicUrl);
  if (urlResult.status !== "ok") return { sent: false, reason: urlResult.status };

  const { control, console } = opts.server;
  let counts: PlayerCounts;
  try {
    const players = await control.players();
    counts = { online: players.online ?? 0, max: players.max };
  } catch {
    return { sent: false, reason: "server-unavailable" };
  }
  if (counts.online <= 0) return { sent: false, reason: "offline" };

  const [version, tps] = await Promise.all([
    safely(opts.fetchVersion),
    // `tps` is a Paper command: only asked where the loader has it.
    safely(async () =>
      (await (opts.tickMetrics?.() ?? true)) ? ((await readTps(console.run))?.m1 ?? null) : null,
    ),
  ]);
  const announcement = buildAnnouncement({
    publicUrl: urlResult.url,
    message: config.message,
    counts,
    version,
    tps1m: tps,
    commandHint: opts.commandHint ?? null,
  });
  await control.broadcast(announcement);
  return { sent: true, online: counts.online, max: counts.max };
}

export function buildAnnouncement(args: {
  publicUrl: string;
  message?: string;
  counts: PlayerCounts;
  version: string | null;
  tps1m: number | null;
  commandHint?: string | null;
}): TextComponentObject[] {
  const message = renderAnnouncementMessage({
    template: args.message ?? DEFAULT_CHAT_ANNOUNCER_CONFIG.message,
    publicUrl: args.publicUrl,
    counts: args.counts,
    version: args.version,
    tps1m: args.tps1m,
  });

  const parts: TextComponentObject[] = [
    { text: "[Beacon] ", color: "green", bold: true },
    ...linkifyUrl(message, args.publicUrl),
  ];
  if (args.commandHint) {
    parts.push(
      { text: "  •  Type ", color: "gray" },
      { text: args.commandHint, color: "aqua" },
      { text: " for commands", color: "gray" },
    );
  }
  return parts;
}

export function renderAnnouncementMessage(args: {
  template: string;
  publicUrl: string;
  counts: PlayerCounts;
  version: string | null;
  tps1m: number | null;
}): string {
  const replacements: Record<string, string> = {
    online: String(args.counts.online),
    max: args.counts.max == null ? "?" : String(args.counts.max),
    version: args.version ?? "unknown",
    tps: args.tps1m == null ? "unknown" : args.tps1m.toFixed(1),
    url: args.publicUrl,
  };
  return args.template.replace(
    /\{(online|max|version|tps|url)\}/g,
    (_match, key: string) => replacements[key] ?? "",
  );
}

function linkifyUrl(message: string, publicUrl: string): TextComponentObject[] {
  const chunks = message.split(publicUrl);
  const components: TextComponentObject[] = [];
  chunks.forEach((chunk, index) => {
    if (chunk) components.push({ text: chunk, color: "white" });
    if (index < chunks.length - 1) {
      components.push({
        text: publicUrl,
        color: "aqua",
        underlined: true,
        clickEvent: { action: "open_url", value: publicUrl },
        hoverEvent: { action: "show_text", contents: "Open this Beacon" },
      });
    }
  });
  if (components.length === 0) {
    components.push({ text: publicUrl, color: "white" });
  }
  return components;
}

function normalizePublicUrl(
  value: string | null,
): { status: "ok"; url: string } | { status: "missing-url" | "invalid-url" } {
  const trimmed = value?.trim().replace(/\/+$/, "");
  if (!trimmed) return { status: "missing-url" };
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { status: "invalid-url" };
    }
    return { status: "ok", url: url.toString().replace(/\/+$/, "") };
  } catch {
    return { status: "invalid-url" };
  }
}

// Optional announcement stats: a failed read leaves the stat as "unknown"
// rather than skipping the announcement.
async function safely<T>(
  read: (() => Promise<T | null>) | undefined,
): Promise<T | null> {
  if (!read) return null;
  try {
    return await read();
  } catch {
    return null;
  }
}

async function fetchMinecraftVersion(): Promise<string | null> {
  const { queryMinecraftStatus } = await import("./minecraft-status.js");
  const status = await queryMinecraftStatus();
  return status.status === "online" ? status.version.name : null;
}

function defaultOnError(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[chat-announcer] tick failed: ${msg}`);
}
