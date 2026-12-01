import {
  clientModEntryFromProvider,
  type ClientModEntry,
  type ClientPackLoader,
} from "@beacon/shared/client-pack";
import type { ModProvider } from "@beacon/shared/mod-provider";
import { SIMPLE_VOICE_CHAT_SLUG } from "@beacon/shared/voice-chat";

export type VoiceClientMod = {
  loader: ClientPackLoader;
  // A loader build for the `.mrpack` dependency (a Fabric/Quilt loader
  // version). Empty for Forge/NeoForge, whose builds the launcher resolves
  // from the loadout's own loader-version env.
  loaderVersion: string;
  // The client-side Simple Voice Chat mod, marked required.
  mod: ClientModEntry;
};

// Resolves the Simple Voice Chat CLIENT mod for a client-pack loader.
//
// This is the crux of voice-on-Paper: the server may run the Bukkit PLUGIN,
// but a player's vanilla-protocol client still needs the matching Fabric (or
// Quilt/Forge/NeoForge) MOD to hear anyone. So we filter Modrinth by the
// CLIENT loader — never the server's — and resolve a loader build for the
// `.mrpack` so one-click Play can install the loader the player lacks.
export async function resolveVoiceClientMod(input: {
  client: ModProvider;
  mcVersion: string;
  loader: ClientPackLoader;
}): Promise<VoiceClientMod> {
  const { client, mcVersion, loader } = input;
  const [project, versions, loaderVersion] = await Promise.all([
    client.getProject(SIMPLE_VOICE_CHAT_SLUG),
    client.listVersions(SIMPLE_VOICE_CHAT_SLUG, {
      loaders: [loader],
      gameVersions: [mcVersion],
    }),
    resolveLoaderVersion(loader, mcVersion),
  ]);

  const version =
    versions.find((v) => v.versionType === "release") ?? versions[0];
  if (!version) {
    throw new Error(
      `No Simple Voice Chat client build for Minecraft ${mcVersion} on ${loader}. ` +
        "Pin a Minecraft version Simple Voice Chat supports before enabling voice.",
    );
  }
  const file = version.files.find((f) => f.primary) ?? version.files[0] ?? null;
  if (!file) {
    throw new Error(
      `Simple Voice Chat ${version.versionNumber} has no downloadable ${loader} file.`,
    );
  }

  return {
    loader,
    loaderVersion,
    mod: clientModEntryFromProvider({
      // The voice client is always a Modrinth project.
      project: { ...project, provider: "modrinth" },
      version,
      file,
      required: true,
      reason: "Required to hear and speak in proximity voice chat on this server.",
    }),
  };
}

// Latest stable loader build for the `.mrpack` dependency. Fabric and Quilt
// expose a metadata endpoint keyed by Minecraft version; Forge/NeoForge bundle
// their loader into the loadout's own version env, so we leave the build empty
// and let the existing client-pack resolution carry it.
async function resolveLoaderVersion(
  loader: ClientPackLoader,
  mcVersion: string,
): Promise<string> {
  if (loader === "fabric") {
    return fetchLoaderVersion(
      `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}`,
    );
  }
  if (loader === "quilt") {
    return fetchLoaderVersion(
      `https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(mcVersion)}`,
    );
  }
  return "";
}

type LoaderMetaRow = { loader?: { version?: unknown; stable?: unknown } };

async function fetchLoaderVersion(url: string): Promise<string> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`loader metadata lookup failed: HTTP ${res.status}`);
  }
  const rows = (await res.json()) as unknown;
  if (!Array.isArray(rows)) {
    throw new Error("loader metadata returned an unexpected shape");
  }
  const candidates = rows.filter(isLoaderMetaRow);
  const stable = candidates.find((row) => row.loader.stable === true);
  const version = (stable ?? candidates[0])?.loader.version;
  if (!version) throw new Error("no loader build found for this Minecraft version");
  return version;
}

function isLoaderMetaRow(
  value: unknown,
): value is { loader: { version: string; stable: boolean } } {
  if (!value || typeof value !== "object") return false;
  const loader = (value as LoaderMetaRow).loader;
  return (
    !!loader &&
    typeof loader.version === "string" &&
    typeof loader.stable === "boolean"
  );
}
