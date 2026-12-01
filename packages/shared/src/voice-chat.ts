// Pure helpers for Beacon's managed Simple Voice Chat integration. No
// `node:*` / drizzle imports so this ships in the browser bundle too (the
// config card reads the slug + port from here).
//
// Voice is modeled as one Modrinth project carried in a loadout's server
// mods. The same `simple-voice-chat` project ships the Paper/Bukkit plugin
// AND the Fabric/Quilt/Forge/NeoForge client mod, so a Paper server runs the
// plugin while its players install the matching Fabric mod from the loadout's
// client pack — see `clientLoader` on the loadout.

import { parseModrinthProjectsEnv } from "./server-mods-service.js";
import type { LoadoutModConfig } from "./mod-config.js";

// The Modrinth slug Beacon pins for proximity voice.
export const SIMPLE_VOICE_CHAT_SLUG = "simple-voice-chat";

// Simple Voice Chat's default UDP port. The server binds it inside the
// container; the host maps `MC_VOICE_HOST_PORT` (default 24454) onto it.
export const SIMPLE_VOICE_CHAT_PORT = 24454;

export const VOICE_CHAT_CONFIG_PATH =
  "voicechat/voicechat-server.properties";

export const VOICE_CHAT_PERMISSION_NODES = {
  listen: "voicechat.listen",
  speak: "voicechat.speak",
  groups: "voicechat.groups",
  admin: "voicechat.admin",
} as const;

export type VoiceChatSettings = {
  maxVoiceDistance: number;
  whisperDistance: number;
  broadcastRange: number;
  enableGroups: boolean;
  allowRecording: boolean;
  spectatorInteraction: boolean;
  spectatorPlayerPossession: boolean;
  forceVoiceChat: boolean;
  loginTimeoutMs: number;
  allowPings: boolean;
};

export const DEFAULT_VOICE_CHAT_SETTINGS: VoiceChatSettings = {
  maxVoiceDistance: 48,
  whisperDistance: 24,
  broadcastRange: -1,
  enableGroups: true,
  allowRecording: true,
  spectatorInteraction: false,
  spectatorPlayerPossession: false,
  forceVoiceChat: false,
  loginTimeoutMs: 10_000,
  allowPings: true,
};

const VOICE_CHAT_SETTINGS_KEYS = {
  maxVoiceDistance: "max_voice_distance",
  whisperDistance: "whisper_distance",
  broadcastRange: "broadcast_range",
  enableGroups: "enable_groups",
  allowRecording: "allow_recording",
  spectatorInteraction: "spectator_interaction",
  spectatorPlayerPossession: "spectator_player_possession",
  forceVoiceChat: "force_voice_chat",
  loginTimeoutMs: "login_timeout",
  allowPings: "allow_pings",
} as const satisfies Record<keyof VoiceChatSettings, string>;

// Whether a `MODRINTH_PROJECTS` value carries the voice mod.
export function hasSimpleVoiceChat(
  modsEnv: string | null | undefined,
): boolean {
  return parseModrinthProjectsEnv(modsEnv ?? "").entries.some(
    (entry) => entry.slug.toLowerCase() === SIMPLE_VOICE_CHAT_SLUG,
  );
}

export function readVoiceChatSettings(
  modConfig: LoadoutModConfig | null | undefined,
): { settings: VoiceChatSettings; configured: boolean } {
  const file = modConfig?.find(
    (entry) =>
      entry.slug.toLowerCase() === SIMPLE_VOICE_CHAT_SLUG &&
      entry.path === VOICE_CHAT_CONFIG_PATH,
  );
  if (!file) {
    return { settings: { ...DEFAULT_VOICE_CHAT_SETTINGS }, configured: false };
  }
  const values = file.values;
  return {
    configured: true,
    settings: normalizeVoiceChatSettings({
      maxVoiceDistance: readNumber(
        values[VOICE_CHAT_SETTINGS_KEYS.maxVoiceDistance],
        DEFAULT_VOICE_CHAT_SETTINGS.maxVoiceDistance,
        { min: 1, max: 256 },
      ),
      whisperDistance: readNumber(
        values[VOICE_CHAT_SETTINGS_KEYS.whisperDistance],
        DEFAULT_VOICE_CHAT_SETTINGS.whisperDistance,
        { min: 0, max: 256 },
      ),
      broadcastRange: readNumber(
        values[VOICE_CHAT_SETTINGS_KEYS.broadcastRange],
        DEFAULT_VOICE_CHAT_SETTINGS.broadcastRange,
        { min: -1, max: 512 },
      ),
      enableGroups: readBoolean(
        values[VOICE_CHAT_SETTINGS_KEYS.enableGroups],
        DEFAULT_VOICE_CHAT_SETTINGS.enableGroups,
      ),
      allowRecording: readBoolean(
        values[VOICE_CHAT_SETTINGS_KEYS.allowRecording],
        DEFAULT_VOICE_CHAT_SETTINGS.allowRecording,
      ),
      spectatorInteraction: readBoolean(
        values[VOICE_CHAT_SETTINGS_KEYS.spectatorInteraction],
        DEFAULT_VOICE_CHAT_SETTINGS.spectatorInteraction,
      ),
      spectatorPlayerPossession: readBoolean(
        values[VOICE_CHAT_SETTINGS_KEYS.spectatorPlayerPossession],
        DEFAULT_VOICE_CHAT_SETTINGS.spectatorPlayerPossession,
      ),
      forceVoiceChat: readBoolean(
        values[VOICE_CHAT_SETTINGS_KEYS.forceVoiceChat],
        DEFAULT_VOICE_CHAT_SETTINGS.forceVoiceChat,
      ),
      loginTimeoutMs: readNumber(
        values[VOICE_CHAT_SETTINGS_KEYS.loginTimeoutMs],
        DEFAULT_VOICE_CHAT_SETTINGS.loginTimeoutMs,
        { min: 1_000, max: 60_000 },
      ),
      allowPings: readBoolean(
        values[VOICE_CHAT_SETTINGS_KEYS.allowPings],
        DEFAULT_VOICE_CHAT_SETTINGS.allowPings,
      ),
    }),
  };
}

export function normalizeVoiceChatSettings(
  settings: VoiceChatSettings,
): VoiceChatSettings {
  return {
    maxVoiceDistance: clampInteger(settings.maxVoiceDistance, 1, 256),
    whisperDistance: clampInteger(settings.whisperDistance, 0, 256),
    broadcastRange: clampNumber(settings.broadcastRange, -1, 512),
    enableGroups: Boolean(settings.enableGroups),
    allowRecording: Boolean(settings.allowRecording),
    spectatorInteraction: Boolean(settings.spectatorInteraction),
    spectatorPlayerPossession: Boolean(settings.spectatorPlayerPossession),
    forceVoiceChat: Boolean(settings.forceVoiceChat),
    loginTimeoutMs: clampInteger(settings.loginTimeoutMs, 1_000, 60_000),
    allowPings: Boolean(settings.allowPings),
  };
}

export function voiceChatSettingsEqual(
  a: VoiceChatSettings,
  b: VoiceChatSettings,
): boolean {
  const left = normalizeVoiceChatSettings(a);
  const right = normalizeVoiceChatSettings(b);
  return (
    left.maxVoiceDistance === right.maxVoiceDistance &&
    left.whisperDistance === right.whisperDistance &&
    left.broadcastRange === right.broadcastRange &&
    left.enableGroups === right.enableGroups &&
    left.allowRecording === right.allowRecording &&
    left.spectatorInteraction === right.spectatorInteraction &&
    left.spectatorPlayerPossession === right.spectatorPlayerPossession &&
    left.forceVoiceChat === right.forceVoiceChat &&
    left.loginTimeoutMs === right.loginTimeoutMs &&
    left.allowPings === right.allowPings
  );
}

export function voiceChatSettingsToProperties(
  settings: VoiceChatSettings,
): Record<string, string> {
  const normalized = normalizeVoiceChatSettings(settings);
  return {
    [VOICE_CHAT_SETTINGS_KEYS.maxVoiceDistance]: String(
      normalized.maxVoiceDistance,
    ),
    [VOICE_CHAT_SETTINGS_KEYS.whisperDistance]: String(
      normalized.whisperDistance,
    ),
    [VOICE_CHAT_SETTINGS_KEYS.broadcastRange]: String(
      normalized.broadcastRange,
    ),
    [VOICE_CHAT_SETTINGS_KEYS.enableGroups]: String(normalized.enableGroups),
    [VOICE_CHAT_SETTINGS_KEYS.allowRecording]: String(
      normalized.allowRecording,
    ),
    [VOICE_CHAT_SETTINGS_KEYS.spectatorInteraction]: String(
      normalized.spectatorInteraction,
    ),
    [VOICE_CHAT_SETTINGS_KEYS.spectatorPlayerPossession]: String(
      normalized.spectatorPlayerPossession,
    ),
    [VOICE_CHAT_SETTINGS_KEYS.forceVoiceChat]: String(
      normalized.forceVoiceChat,
    ),
    [VOICE_CHAT_SETTINGS_KEYS.loginTimeoutMs]: String(
      normalized.loginTimeoutMs,
    ),
    [VOICE_CHAT_SETTINGS_KEYS.allowPings]: String(normalized.allowPings),
  };
}

export function upsertVoiceChatSettingsModConfig(
  modConfig: LoadoutModConfig,
  settings: VoiceChatSettings,
): LoadoutModConfig {
  const rest = modConfig.filter(
    (entry) =>
      entry.slug.toLowerCase() !== SIMPLE_VOICE_CHAT_SLUG ||
      entry.path !== VOICE_CHAT_CONFIG_PATH,
  );
  return [
    ...rest,
    {
      slug: SIMPLE_VOICE_CHAT_SLUG,
      path: VOICE_CHAT_CONFIG_PATH,
      format: "properties",
      values: voiceChatSettingsToProperties(settings),
    },
  ];
}

// The values Beacon owns in `voicechat-server.properties`. `voiceHost` is what
// a player's client dials for the UDP voice stream. Simple Voice Chat accepts a
// full `host:port`, a port-only value (keep the auto-detected host, override the
// port), or empty (auto-detect both from the Minecraft connection). Beacon picks
// the narrowest form that's correct:
//   - public host known (custom domain)            → `host:externalPort`
//   - no host, but external port ≠ the bound port  → `externalPort` (port-only)
//   - no host, external port == bound port (1:1)   → empty (full auto-detect)
// The port-only branch is what keeps multi-Beacon hosts working: when the host
// publishes the voice port on a number other than the one SVC binds inside the
// container, auto-detect would otherwise announce the bound port and every
// client would dial the wrong one.
export type VoiceChatServerConfig = {
  port: number;
  bindAddress: string;
  voiceHost: string;
};

export function buildVoiceChatServerConfig(input: {
  port?: number;
  publicHost?: string | null;
  publicPort?: number | null;
}): VoiceChatServerConfig {
  const port = normalizePort(input.port, SIMPLE_VOICE_CHAT_PORT);
  const publicPort = normalizePort(input.publicPort ?? undefined, port);
  const host = input.publicHost?.trim() ?? "";
  let voiceHost = "";
  if (host) {
    voiceHost = `${host}:${publicPort}`;
  } else if (publicPort !== port) {
    voiceHost = String(publicPort);
  }
  return { port, bindAddress: "*", voiceHost };
}

export function serializeVoiceChatServerProperties(
  config: VoiceChatServerConfig,
): string {
  return [
    "# Managed by Beacon — overwritten on the next server recreate.",
    `port=${config.port}`,
    `bind_address=${config.bindAddress}`,
    `voice_host=${config.voiceHost}`,
    "",
  ].join("\n");
}

function normalizePort(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > 65535) return fallback;
  return value;
}

function readBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const value = raw.trim().toLowerCase();
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
}

function readNumber(
  raw: string | undefined,
  fallback: number,
  bounds: { min: number; max: number },
): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw.trim());
  return clampNumber(parsed, bounds.min, bounds.max, fallback);
}

function clampInteger(value: number, min: number, max: number): number {
  return Math.round(clampNumber(value, min, max));
}

function clampNumber(
  value: number,
  min: number,
  max: number,
  fallback = min,
): number {
  if (!Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}
