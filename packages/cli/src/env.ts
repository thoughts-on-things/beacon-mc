import { randomBytes } from "node:crypto";
import { containerNamesForInstance, normalizeInstanceName } from "./instance.js";
import {
  adminRpcMemoryLimit,
  DEFAULT_MAP_RENDER_MEMORY,
  DEFAULT_WEB_MEMORY_LIMIT,
  minecraftMemoryLimit,
} from "./memory.js";
import { RECOMMENDED_MINECRAFT_IMAGE, RECOMMENDED_MINECRAFT_VERSION } from "./minecraft-runtime.js";
import { defaultBeaconVersion } from "./version.js";

export type IngressMode = "tailscale" | "custom" | "local";

/** URL the dashboard is reached at in local mode (loopback, plain HTTP). */
export const LOCAL_APP_URL = "http://localhost:3000";

/** All valid COMPOSE_PROFILES values for ingress selection. */
export const VALID_INGRESS_PROFILES = ["tailscale", "custom-domain", "custom-domain-shared", "local"] as const;
export type IngressProfile = (typeof VALID_INGRESS_PROFILES)[number];

export type McDifficulty = "peaceful" | "easy" | "normal" | "hard";
export type McGameMode = "survival" | "creative" | "adventure" | "spectator";

export type InitConfig = {
  adminUsername: string;
  acmeEmail: string;
  appUrl: string;
  beaconVersion: string;
  instanceName: string;
  ingressMode: IngressMode;
  memory: string;
  mcPort: string;
  publicHost: string;
  tailscaleAuthKey: string;
  tailscaleHostname: string;
  timezone: string;
  mcImage: string;
  mcVersion: string;
  motd: string;
  maxPlayers: string;
  difficulty: McDifficulty;
  gameMode: McGameMode;
};

// Required in every mode. Beacon no longer holds Microsoft OAuth credentials:
// Atlas brokers Minecraft login (see docs/AUTH_BROKER.md). The
// per-Beacon client id/secret are written by `beacon auth register` (run during
// init), so they are intentionally NOT required here — a Beacon can boot before
// it has registered; sign-in just reports "not configured" until it does.
const baseRequiredEnvKeys = [
  "MC_RCON_PASSWORD",
  "ADMIN_RPC_TOKEN",
  "BEACON_SESSION_SECRET",
  "BEACON_AUTH_ISSUER",
  "PUBLIC_APP_URL",
  "BOOTSTRAP_ADMIN_USERNAME",
  "MC_IMAGE",
  "MC_VERSION",
] as const;

export function defaultInitConfig(): InitConfig {
  return {
    adminUsername: "admin",
    acmeEmail: "",
    appUrl: "https://mc.example.ts.net",
    // Pin to the running CLI's version — Beacon ships the CLI and images in
    // lockstep, so this is the matching release. Never default to the moving
    // `latest` tag: it hides which version is running and breaks update checks.
    beaconVersion: defaultBeaconVersion(),
    instanceName: "beacon",
    ingressMode: "tailscale",
    memory: "4G",
    mcPort: "25565",
    publicHost: "",
    tailscaleAuthKey: "",
    tailscaleHostname: "mc",
    timezone: "UTC",
    mcImage: RECOMMENDED_MINECRAFT_IMAGE,
    mcVersion: RECOMMENDED_MINECRAFT_VERSION,
    motd: "Minecraft_Server",
    maxPlayers: "20",
    difficulty: "normal",
    gameMode: "survival",
  };
}

/** The COMPOSE_PROFILES value that selects the ingress proxy for a mode. */
export function composeProfileFor(mode: IngressMode): IngressProfile {
  switch (mode) {
    case "custom":
      return "custom-domain-shared";
    case "local":
      // No proxy service runs in local mode; the `local` profile matches none
      // of the gated ingress services. The CLI layers docker-compose.local.yml
      // to publish web directly to the host loopback instead.
      return "local";
    default:
      return "tailscale";
  }
}

/** Whether a profile string uses the shared ingress. */
export function isSharedIngressProfile(env: ReadonlyMap<string, string>): boolean {
  return (env.get("COMPOSE_PROFILES") ?? "").includes("custom-domain-shared");
}

/** Whether a profile string uses any custom-domain ingress (shared or per-stack). */
export function isCustomDomainProfile(env: ReadonlyMap<string, string>): boolean {
  const profiles = env.get("COMPOSE_PROFILES") ?? "";
  return profiles.includes("custom-domain");
}

/**
 * Whether Tailscale should run in userspace networking on this host. Kernel mode
 * needs /dev/net/tun + caps, which Docker Desktop's VM (macOS/Windows) doesn't
 * expose to containers; native Linux does. Baked into TS_USERSPACE at create
 * time so the choice follows the deploy host even when a later upgrade runs from
 * a container (see projectOverlays for the matching overlay rule).
 */
export function tailscaleUsesUserspace(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "darwin" || platform === "win32";
}

/** The bare hostname Caddy serves, derived from the public app URL. */
export function domainFromUrl(url: string): string {
  try {
    return new URL(url.trim()).hostname;
  } catch {
    return "";
  }
}

export function createEnvFile(config: InitConfig, platform: NodeJS.Platform = process.platform) {
  const publicHost = config.publicHost.trim();
  const custom = config.ingressMode === "custom";
  const local = config.ingressMode === "local";
  const beaconDomain = custom ? domainFromUrl(config.appUrl) : "";
  const appUrl = local ? LOCAL_APP_URL : config.appUrl;
  const tsUserspace = tailscaleUsesUserspace(platform);
  const instanceName = normalizeInstanceName(config.instanceName);
  const containers = containerNamesForInstance(instanceName);
  const mcPort = config.mcPort.trim() || "25565";
  // The Beacon Atlas this Beacon publishes to AND brokers Minecraft login
  // through. The one Atlas owns both.
  const atlasUrl = "https://beacon-mc.io";
  return [
    "# Generated by the Beacon CLI.",
    "# Review these values before first boot.",
    "",
    "# Instance identity. These names let multiple beacons coexist on one host.",
    `BEACON_INSTANCE=${instanceName}`,
    `COMPOSE_PROJECT_NAME=${instanceName}`,
    `MINECRAFT_CONTAINER=${containers.minecraft}`,
    `ADMIN_RPC_CONTAINER=${containers.adminRpc}`,
    `WEB_CONTAINER=${containers.web}`,
    `TAILSCALE_CONTAINER=${containers.tailscale}`,
    `CADDY_CONTAINER=${containers.caddy}`,
    `ATLAS_CONTAINER=${containers.atlas}`,
    "",
    `MC_RCON_PASSWORD=${secret(24)}`,
    `ADMIN_RPC_TOKEN=${secret(32)}`,
    "# Signs this Beacon's first-party session + login cookies.",
    `BEACON_SESSION_SECRET=${secret(32)}`,
    "",
    "# Atlas auth broker. Atlas owns Microsoft/Minecraft login; this Beacon is a",
    "# relying party, so there is no per-Beacon Microsoft app. BEACON_AUTH_ISSUER",
    "# is the Atlas that brokers login (the same Atlas as BEACON_ATLAS_URL below).",
    "# The client id/secret are written by `beacon auth register` (run for you",
    "# during init); the redirect URI registered with Atlas is",
    "# <PUBLIC_APP_URL>/auth/atlas/callback.",
    "# Public joining is not an env flag: configure it in the web dashboard at",
    "# /admin/atlas/profile by setting Join policy to Open.",
    `BEACON_AUTH_ISSUER=${atlasUrl}`,
    "BEACON_AUTH_CLIENT_ID=",
    "BEACON_AUTH_CLIENT_SECRET=",
    "",
    "# Ingress mode. `tailscale` exposes the dashboard over Tailscale",
    "# Serve/Funnel; `custom-domain-shared` serves it via the shared Caddy ingress;",
    "# `local` publishes the dashboard on this host's loopback (no remote",
    "# ingress, no TLS) for running a beacon on your own machine.",
    `COMPOSE_PROFILES=${composeProfileFor(config.ingressMode)}`,
    "",
    `PUBLIC_APP_URL=${appUrl}`,
    `BOOTSTRAP_ADMIN_USERNAME=${config.adminUsername}`,
    "",
    "# Local ingress (COMPOSE_PROFILES=local). Host port the dashboard is",
    "# published on at http://localhost:<port>. Keep PUBLIC_APP_URL in sync if",
    "# you change it.",
    "BEACON_WEB_PORT=3000",
    "",
    "# Tailscale ingress (COMPOSE_PROFILES=tailscale). Create an auth key at",
    "# https://login.tailscale.com/admin/settings/keys",
    `TS_AUTHKEY=${custom || local ? "" : config.tailscaleAuthKey}`,
    `TS_HOSTNAME=${config.tailscaleHostname}`,
    "TS_EXTRA_ARGS=--accept-routes=false",
    "# Tailscale networking mode. `false` (kernel) is set on Linux hosts, where",
    "# the CLI also layers docker-compose.tailscale-kernel.yml for /dev/net/tun +",
    "# caps; `true` (userspace) is set on macOS/Windows, where Docker Desktop's VM",
    "# can't expose the tun device to containers.",
    `TS_USERSPACE=${tsUserspace}`,
    "",
    "# Custom-domain ingress (COMPOSE_PROFILES=custom-domain-shared). Shared Caddy",
    "# issues a Let's Encrypt certificate for this domain; needs inbound TCP 80 + 443.",
    `BEACON_DOMAIN=${beaconDomain}`,
    "# ACME contact email. Required in custom-domain mode. Setting this also",
    "# enables ZeroSSL as a fallback CA so a Let's Encrypt rate-limit error",
    "# (5 certs / 168h per identifier) doesn't take the dashboard down — Caddy",
    "# auto-provisions EAB with ZeroSSL on your behalf using this address.",
    `BEACON_ACME_EMAIL=${custom ? config.acmeEmail : ""}`,
    "",
    `MC_IMAGE=${config.mcImage}`,
    `MC_VERSION=${config.mcVersion}`,
    `MC_PUBLIC_HOST=${publicHost}`,
    `MC_HOST_PORT=${mcPort}`,
    `MC_PUBLIC_PORT=${mcPort}`,
    "# UDP port for proximity voice (Simple Voice Chat). Always mapped; open it",
    "# at the host firewall + cloud security group with `beacon firewall`.",
    "MC_VOICE_HOST_PORT=24454",
    "# UDP port for Bedrock crossplay (Geyser). Always mapped; open it the same",
    "# way when you turn crossplay on.",
    "MC_BEDROCK_HOST_PORT=19132",
    "MC_TYPE=PAPER",
    `MC_MEMORY=${config.memory}`,
    "",
    "# Container memory limits. Each caps a service so one beacon can't exhaust",
    "# host RAM and crash the box — essential when several beacons share a host.",
    "# The CLI recomputes MC_MEMORY_LIMIT / ADMIN_RPC_MEMORY_LIMIT from the heap",
    "# sizes on every deploy; raise MC_MEMORY_LIMIT for heavy-plugin servers.",
    `MC_MEMORY_LIMIT=${minecraftMemoryLimit(config.memory)}`,
    `MAP_RENDER_MEMORY=${DEFAULT_MAP_RENDER_MEMORY}`,
    `ADMIN_RPC_MEMORY_LIMIT=${adminRpcMemoryLimit(DEFAULT_MAP_RENDER_MEMORY)}`,
    `WEB_MEMORY_LIMIT=${DEFAULT_WEB_MEMORY_LIMIT}`,
    "",
    "# Optional CPU quota (cores) for the Minecraft container. 0 = unlimited",
    "# (default), so this does nothing until you set it. Cap it on a shared host",
    "# so one beacon can't monopolise CPU, or on a small box to reserve cores for",
    "# the OS + the live-map renderer. A positive value is re-applied on each",
    "# managed recreate; removing the cap needs a container recreate. Minecraft's",
    "# main tick is single-threaded, so this bounds total CPU, not per-tick speed.",
    "# Example: MC_CPU_LIMIT=3 on a 4-core host.",
    "MC_CPU_LIMIT=0",
    `MC_DIFFICULTY=${config.difficulty}`,
    `MC_MODE=${config.gameMode}`,
    `MC_MOTD=${config.motd}`,
    `MC_MAX_PLAYERS=${config.maxPlayers}`,
    "MC_VIEW_DISTANCE=10",
    "MC_SIMULATION_DISTANCE=10",
    "MC_SPAWN_PROTECTION=0",
    "# Seconds after the last player leaves before world ticks and idle CPU",
    "# pause. Works on every supported Minecraft version; 0 disables it.",
    "MC_SMART_SLEEP_SECONDS=60",
    "# Plugins/mods Beacon installs into the MC server on each boot.",
    "# Empty by default — the live 3D map runs in admin-rpc, not inside",
    "# the MC server, so no plugin/mod is required.",
    "MC_MODRINTH_PROJECTS=",
    `TZ=${config.timezone}`,
    "",
    `BEACON_VERSION=${config.beaconVersion}`,
    "",
    "# The Beacon Atlas the onboarding flow renders the live globe from and the",
    "# Atlas listing card hands off to. Leave the default; it points at the",
    "# Beacon Atlas at beacon-mc.io.",
    `BEACON_ATLAS_URL=${atlasUrl}`,
    "",
  ].join("\n");
}

export function parseEnvFile(input: string) {
  const env = new Map<string, string>();

  for (const rawLine of input.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;

    const equals = line.indexOf("=");
    if (equals === -1) continue;

    const key = line.slice(0, equals).trim();
    const value = line.slice(equals + 1).trim();
    env.set(key, value);
  }

  return env;
}

/** Ingress mode implied by a parsed .env, defaulting to tailscale. */
export function ingressModeFromEnv(env: ReadonlyMap<string, string>): IngressMode {
  const profiles = (env.get("COMPOSE_PROFILES") ?? "").split(",").map((profile) => profile.trim());
  if (profiles.includes("custom-domain-shared") || profiles.includes("custom-domain")) return "custom";
  if (profiles.includes(composeProfileFor("local"))) return "local";
  return "tailscale";
}

export function missingRequiredEnv(env: ReadonlyMap<string, string>): string[] {
  const mode = ingressModeFromEnv(env);
  let modeKeys: string[];
  if (mode === "custom") {
    // Shared ingress: ACME email lives in the ingress project, not per-beacon.
    // Per-stack (legacy): still needs BEACON_ACME_EMAIL in the beacon .env.
    modeKeys = isSharedIngressProfile(env)
      ? ["BEACON_DOMAIN"]
      : ["BEACON_DOMAIN", "BEACON_ACME_EMAIL"];
  } else if (mode === "tailscale") {
    modeKeys = ["TS_AUTHKEY"];
  } else {
    // Local mode never reaches out through an ingress provider.
    modeKeys = [];
  }
  return [...baseRequiredEnvKeys, ...modeKeys].filter((key) => (env.get(key) ?? "").trim().length === 0);
}

function secret(bytes: number) {
  return randomBytes(bytes).toString("hex");
}
