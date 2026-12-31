// Bedrock crossplay at the recreate boundary.
//
// The toggle is the BEACON_BEDROCK_CROSSPLAY pseudo-key on the declared env.
// Here it becomes Geyser, Floodgate and ViaVersion download URLs appended to itzg's
// `PLUGINS` list, which the CurseForge and custom-mods passes have just
// rebuilt from the selection. Running after them means turning crossplay off (or
// leaving a supported loader) drops the jars on the next recreate, through the
// same REMOVE_OLD_MODS reconciliation as every other plugin. The pseudo-key
// itself is stripped from the container env later, in the payload builder.

import {
  BEDROCK_CROSSPLAY_PLUGIN_URLS,
  SECURE_PROFILE_ENV_KEY,
  VIAVERSION_REPO,
  bedrockCrossplayBlocker,
  isBedrockCrossplayEnabled,
} from "@beacon/shared/bedrock-crossplay";
import {
  envArrayToMap,
  envEntryKey,
} from "@beacon/shared/managed-env-service";

import { resolveLatestArtifact } from "./custom-mod-sources.js";

type Logger = (level: "info" | "warn", message: string) => void;

// GitHub's asset API needs a special Accept header that itzg doesn't send, so
// build the plain download URL from the release it found.
async function latestViaVersionUrl(): Promise<string> {
  const { label, filename } = await resolveLatestArtifact(
    {
      kind: "github-release",
      repo: VIAVERSION_REPO,
      assetPattern: "ViaVersion-*.jar",
      includePrereleases: false,
    },
    null,
  );
  return `https://github.com/${VIAVERSION_REPO}/releases/download/${label}/${filename}`;
}

// An operator who added ViaVersion themselves keeps their copy: two would clash.
function hasViaVersion(env: Record<string, string>): boolean {
  return /viaversion|P1OZGk5p/i.test(
    `${env.PLUGINS ?? ""},${env.MODRINTH_PROJECTS ?? ""}`,
  );
}

export async function applyBedrockCrossplayEnv(
  env: readonly string[],
  log: Logger,
  resolveViaVersion: () => Promise<string> = latestViaVersionUrl,
): Promise<string[]> {
  const map = envArrayToMap(env);
  if (!isBedrockCrossplayEnabled(map)) return [...env];

  const blocker = bedrockCrossplayBlocker(map);
  if (blocker) {
    // The verb refuses to enable crossplay here, but a later loader or version
    // switch can leave the flag set. Boot without it rather than fail.
    log("warn", `  Bedrock crossplay is on but can't run: ${blocker} Skipping it.`);
    return [...env];
  }

  const existing = (map.PLUGINS ?? "")
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean);
  const urls = [
    ...existing,
    ...BEDROCK_CROSSPLAY_PLUGIN_URLS.filter((url) => !existing.includes(url)),
  ];
  log("info", "  PLUGINS: + Geyser and Floodgate for Bedrock crossplay");
  if (!hasViaVersion(map)) {
    try {
      urls.push(await resolveViaVersion());
      log("info", "  PLUGINS: + ViaVersion so Geyser can join this Minecraft version");
    } catch (err) {
      // Java players don't need it, so a GitHub outage mustn't block the apply.
      const msg = err instanceof Error ? err.message : String(err);
      log(
        "warn",
        `  Couldn't find the latest ViaVersion (${msg}). Bedrock players may not get in until the next apply.`,
      );
    }
  }
  if ((map[SECURE_PROFILE_ENV_KEY] ?? "").trim().toUpperCase() !== "FALSE") {
    log("info", `  ${SECURE_PROFILE_ENV_KEY}=FALSE so Bedrock players can chat`);
  }
  const replaced = new Set(["PLUGINS", SECURE_PROFILE_ENV_KEY]);
  return [
    ...env.filter((entry) => !replaced.has(envEntryKey(entry).toUpperCase())),
    `PLUGINS=${urls.join(",")}`,
    `${SECURE_PROFILE_ENV_KEY}=FALSE`,
  ];
}
