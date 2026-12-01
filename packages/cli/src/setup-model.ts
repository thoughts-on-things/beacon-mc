import path from "node:path";
import { homedir } from "node:os";
import { defaultInitConfig, LOCAL_APP_URL, type IngressMode, type InitConfig, type McDifficulty, type McGameMode } from "./env.js";
import { defaultTailscaleHostname, deriveInstanceName, normalizeInstanceName } from "./instance.js";
import { minecraftRuntimePresets } from "./minecraft-runtime.js";
import { isConcreteVersion } from "./version.js";

export type SetupFieldId =
  | "dir"
  | "instanceName"
  | "ingressMode"
  | "appUrl"
  | "acmeEmail"
  | "adminUsername"
  | "tailscaleAuthKey"
  | "tailscaleHostname"
  | "beaconVersion"
  | "mcPort"
  | "memory"
  | "publicHost"
  | "timezone"
  | "mcImage"
  | "mcVersion"
  | "motd"
  | "maxPlayers"
  | "difficulty"
  | "gameMode";

const MC_DIFFICULTIES: readonly McDifficulty[] = ["peaceful", "easy", "normal", "hard"] as const;
const MC_GAME_MODES: readonly McGameMode[] = ["survival", "creative", "adventure", "spectator"] as const;

export type SetupDraft = InitConfig & {
  dir: string;
};

export type SetupFieldOption = { value: string; label: string };
export type SetupFieldSuggestion = {
  value: string;
  label: string;
  detail: string;
  presetId?: string;
};

export type SetupField = {
  id: SetupFieldId;
  label: string;
  hint: string;
  required: boolean;
  sensitive?: boolean;
  /** When present, render the field as a select instead of a text input. */
  options?: readonly SetupFieldOption[];
  /** Searchable completions for editable fields. */
  suggestions?: readonly SetupFieldSuggestion[];
};

export type SetupStep = {
  id: string;
  title: string;
  description: string;
  fields: SetupFieldId[];
};

export const setupFields: Record<SetupFieldId, SetupField> = {
  dir: {
    id: "dir",
    label: "Deployment directory",
    hint: "Where Beacon will write compose files, .env, data, and backups.",
    required: true,
  },
  instanceName: {
    id: "instanceName",
    label: "Beacon name",
    hint: "Short instance id used for Docker project, container, and volume names. Must be unique on this host.",
    required: true,
  },
  ingressMode: {
    id: "ingressMode",
    label: "Ingress mode",
    hint: "How the dashboard is reached: tailscale (zero-config, default), custom (your own domain, TLS via Caddy), or local (this machine only, http://localhost).",
    required: true,
  },
  appUrl: {
    id: "appUrl",
    label: "Public web URL",
    hint: "The HTTPS URL players and admins use for the Beacon web app. In custom mode its hostname becomes BEACON_DOMAIN. Local mode fixes it to http://localhost:3000.",
    required: true,
  },
  adminUsername: {
    id: "adminUsername",
    label: "Bootstrap admin username",
    hint: "Operator-facing fallback name for first-run logs. The actual admin claims Beacon with Minecraft login.",
    required: true,
  },
  acmeEmail: {
    id: "acmeEmail",
    label: "ACME contact email",
    hint: "Email registered with Let's Encrypt and ZeroSSL. Setting this enables ZeroSSL as a fallback if Let's Encrypt's 5-certs-per-week rate limit is hit. Custom-domain mode only.",
    required: true,
  },
  tailscaleAuthKey: {
    id: "tailscaleAuthKey",
    label: "Tailscale auth key",
    hint: "Generated in Tailscale admin settings. Saved into .env as TS_AUTHKEY.",
    required: true,
    sensitive: true,
  },
  tailscaleHostname: {
    id: "tailscaleHostname",
    label: "Tailscale hostname",
    hint: "Short machine name used by Tailscale Serve/Funnel, usually mc.",
    required: true,
  },
  beaconVersion: {
    id: "beaconVersion",
    label: "Beacon release",
    hint: "Pin a concrete release like 1.2.0. `latest` is rejected — it hides which version is running and breaks update checks.",
    required: true,
  },
  memory: {
    id: "memory",
    label: "Minecraft memory",
    hint: "Container heap limit such as 2G, 4G, or 8192M.",
    required: true,
  },
  mcPort: {
    id: "mcPort",
    label: "Minecraft host port",
    hint: "TCP port published on the VPS for this Minecraft server. Use 25565 for the first beacon; later beacons get 25566, 25567, etc.",
    required: true,
  },
  publicHost: {
    id: "publicHost",
    label: "Minecraft public host",
    hint: "Optional DNS name players use for port 25565. Leave blank for raw host/IP.",
    required: false,
  },
  timezone: {
    id: "timezone",
    label: "Server timezone",
    hint: "IANA timezone used by containers, for example UTC or America/New_York.",
    required: true,
  },
  mcVersion: {
    id: "mcVersion",
    label: "Minecraft version",
    hint: "Explicit Paper/Minecraft release like 26.3. Press Enter on a suggestion to apply its matching image.",
    required: true,
    suggestions: minecraftRuntimePresets.map((preset) => ({
      value: preset.mcVersion,
      label: preset.recommended ? `${preset.label} (recommended)` : preset.label,
      detail: preset.mcImage,
      presetId: preset.id,
    })),
  },
  mcImage: {
    id: "mcImage",
    label: "Minecraft image",
    hint: "Explicit itzg image tag or digest, for example itzg/minecraft-server:java25. Press Enter on a suggestion to apply its matching version.",
    required: true,
    suggestions: minecraftRuntimePresets.map((preset) => ({
      value: preset.mcImage,
      label: preset.recommended ? `${preset.label} (recommended)` : preset.label,
      detail: `MC_VERSION ${preset.mcVersion}`,
      presetId: preset.id,
    })),
  },
  motd: {
    id: "motd",
    label: "Server MOTD",
    hint: "Message shown in the Minecraft server list. Underscores render as spaces in the vanilla client.",
    required: true,
  },
  maxPlayers: {
    id: "maxPlayers",
    label: "Max players",
    hint: "Player slot cap, e.g. 20.",
    required: true,
  },
  difficulty: {
    id: "difficulty",
    label: "Difficulty",
    hint: "How dangerous mobs and survival are.",
    required: true,
    options: MC_DIFFICULTIES.map((value) => ({ value, label: value })),
  },
  gameMode: {
    id: "gameMode",
    label: "Default gamemode",
    hint: "What mode new players spawn in.",
    required: true,
    options: MC_GAME_MODES.map((value) => ({ value, label: value })),
  },
};

export const setupSteps: SetupStep[] = [
  {
    id: "project",
    title: "Project",
    description: "Choose where this hosted beacon lives and which release it should run.",
    fields: ["dir", "instanceName", "beaconVersion"],
  },
  {
    id: "web-auth",
    title: "Web + Auth",
    description:
      "Pick how the dashboard is reached. Minecraft login is brokered by Atlas — no Microsoft app to configure; the CLI registers this Beacon with Atlas automatically.",
    fields: [
      "ingressMode",
      "appUrl",
      "adminUsername",
      "tailscaleAuthKey",
      "tailscaleHostname",
      "acmeEmail",
    ],
  },
  {
    id: "minecraft",
    title: "Minecraft",
    description: "Set the player-facing host details and baseline server resources.",
    fields: ["publicHost", "mcPort", "memory", "timezone", "mcImage", "mcVersion", "motd", "maxPlayers", "difficulty", "gameMode"],
  },
  {
    id: "review",
    title: "Review",
    description: "Beacon will generate service secrets and write the deployment files.",
    fields: [],
  },
];

export function defaultProjectDir(): string {
  return path.join(homedir(), ".beacon");
}

export function createSetupDraft(overrides: Partial<SetupDraft>): SetupDraft {
  const dir = path.resolve(overrides.dir ?? defaultProjectDir());
  const instanceName = normalizeInstanceName(overrides.instanceName ?? deriveInstanceName(dir));
  return {
    ...defaultInitConfig(),
    dir,
    instanceName,
    tailscaleHostname: overrides.tailscaleHostname ?? defaultTailscaleHostname(instanceName),
    ...defined(overrides),
  };
}

export function setupValue(draft: SetupDraft, field: SetupFieldId): string {
  return draft[field];
}

export function updateSetupValue(draft: SetupDraft, field: SetupFieldId, value: string): SetupDraft {
  return {
    ...draft,
    [field]: value,
  } as SetupDraft;
}

/**
 * Whether a field applies to the current draft. Ingress credentials are gated
 * by mode: Tailscale keys only in tailscale mode, the ACME email only in custom
 * mode. Local mode reaches nothing out and fixes its own URL, so it needs none
 * of them. Wizard and plain prompt both use this to skip inactive fields.
 */
export function isFieldActive(draft: SetupDraft, field: SetupFieldId): boolean {
  if (field === "tailscaleAuthKey" || field === "tailscaleHostname") {
    return draft.ingressMode === "tailscale";
  }
  if (field === "acmeEmail") {
    return draft.ingressMode === "custom";
  }
  if (field === "appUrl") {
    // Local mode derives http://localhost:3000; the user doesn't supply a URL.
    return draft.ingressMode !== "local";
  }
  return true;
}

export function isFieldRequired(draft: SetupDraft, field: SetupFieldId): boolean {
  return isFieldActive(draft, field) && setupFields[field].required;
}

export function validateSetupField(draft: SetupDraft, field: SetupFieldId): string | undefined {
  const spec = setupFields[field];
  const value = setupValue(draft, field).trim();

  if (isFieldRequired(draft, field) && value.length === 0) return `${spec.label} is required.`;

  if (field === "ingressMode" && value.length > 0 && value !== "tailscale" && value !== "custom" && value !== "local") {
    return "Ingress mode must be tailscale, custom, or local.";
  }

  if (field === "instanceName" && value.length > 0 && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(value)) {
    return "Beacon name must use lowercase letters, numbers, and dashes.";
  }

  if (field === "appUrl" && value.length > 0) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:") return "Public web URL must use https.";
    } catch {
      return "Public web URL must be a valid URL.";
    }
  }

  if (field === "acmeEmail" && isFieldActive(draft, field) && value.length > 0) {
    // Permissive RFC-5321-ish check: local@domain.tld. Caddy / Let's Encrypt
    // will reject anything malformed on first ACME registration anyway, so
    // we just guard against typos before writing .env.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      return "ACME contact email must look like name@domain.tld.";
    }
  }

  if (field === "memory" && value.length > 0 && !/^[1-9][0-9]*(M|G)$/i.test(value)) {
    return "Memory must look like 2G, 4G, or 8192M.";
  }

  if (field === "mcPort" && value.length > 0) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 65535) return "Minecraft host port must be between 1 and 65535.";
  }

  if (field === "tailscaleHostname" && value.length > 0 && !/^[a-z0-9][a-z0-9-]{0,62}$/i.test(value)) {
    return "Tailscale hostname must be DNS-safe.";
  }

  if (field === "beaconVersion" && value.length > 0 && !isConcreteVersion(value)) {
    return "Beacon release must be a concrete version like 1.2.0 (not `latest`).";
  }

  if (field === "mcVersion" && value.length > 0) {
    if (/^(latest|snapshot)$/i.test(value)) {
      return "Minecraft version must be an explicit release like 26.3.";
    }
    if (!/^[0-9]+\.[0-9]+(\.[0-9]+){0,2}$/.test(value)) {
      return "Minecraft version must be an explicit release like 26.3.";
    }
  }

  if (field === "mcImage" && value.length > 0 && !hasExplicitDockerReference(value)) {
    return "Minecraft image must include an explicit non-latest tag or digest.";
  }

  if (field === "maxPlayers" && value.length > 0) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 1000) return "Max players must be an integer between 1 and 1000.";
  }

  if (field === "difficulty" && value.length > 0 && !MC_DIFFICULTIES.includes(value as McDifficulty)) {
    return `Difficulty must be one of: ${MC_DIFFICULTIES.join(", ")}.`;
  }

  if (field === "gameMode" && value.length > 0 && !MC_GAME_MODES.includes(value as McGameMode)) {
    return `Gamemode must be one of: ${MC_GAME_MODES.join(", ")}.`;
  }

  if (field === "motd" && value.length > 60) {
    return "MOTD is capped at 60 characters by the vanilla client.";
  }

  return undefined;
}

export function validateSetupStep(draft: SetupDraft, step: SetupStep) {
  return Object.fromEntries(
    step.fields
      .map((field) => [field, validateSetupField(draft, field)] as const)
      .filter(([, error]) => error != null),
  ) as Partial<Record<SetupFieldId, string>>;
}

export function validateSetup(draft: SetupDraft) {
  return setupSteps.reduce<Partial<Record<SetupFieldId, string>>>((errors, step) => {
    return {
      ...errors,
      ...validateSetupStep(draft, step),
    };
  }, {});
}

export function setupHasErrors(errors: Partial<Record<SetupFieldId, string>>) {
  return Object.values(errors).some(Boolean);
}

export function setupDraftToConfig(draft: SetupDraft): InitConfig {
  const ingressMode: IngressMode =
    draft.ingressMode === "custom" ? "custom" : draft.ingressMode === "local" ? "local" : "tailscale";
  const difficulty: McDifficulty = MC_DIFFICULTIES.includes(draft.difficulty) ? draft.difficulty : "normal";
  const gameMode: McGameMode = MC_GAME_MODES.includes(draft.gameMode) ? draft.gameMode : "survival";
  return {
    adminUsername: draft.adminUsername.trim(),
    acmeEmail: ingressMode === "custom" ? draft.acmeEmail.trim() : "",
    // Local mode fixes the URL to loopback; createEnvFile re-derives it too, but
    // keeping it here means review screens and success output show the real URL.
    appUrl: ingressMode === "local" ? LOCAL_APP_URL : draft.appUrl.trim(),
    beaconVersion: draft.beaconVersion.trim(),
    instanceName: normalizeInstanceName(draft.instanceName),
    ingressMode,
    memory: draft.memory.trim().toUpperCase(),
    mcPort: draft.mcPort.trim(),
    publicHost: draft.publicHost.trim(),
    tailscaleAuthKey: ingressMode === "tailscale" ? draft.tailscaleAuthKey.trim() : "",
    tailscaleHostname: draft.tailscaleHostname.trim(),
    timezone: draft.timezone.trim(),
    mcImage: draft.mcImage.trim(),
    mcVersion: draft.mcVersion.trim(),
    motd: draft.motd.trim(),
    maxPlayers: draft.maxPlayers.trim(),
    difficulty,
    gameMode,
  };
}

function defined<T extends Record<string, unknown>>(values: T): Partial<T> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Partial<T>;
}

function hasExplicitDockerReference(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.includes("@sha256:")) return true;
  const lastSlash = trimmed.lastIndexOf("/");
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon <= lastSlash) return false;
  return trimmed.slice(lastColon + 1).toLowerCase() !== "latest";
}
