/**
 * The CurseForge `AddonProvider` for the launcher's "add your own mods"
 * flow. CurseForge's API needs a key even for reads, so the provider is
 * only registered when one was baked in at build time
 * (`VITE_CF_API_KEY`) — distributing an approved app key inside the
 * binary is CurseForge's intended model for launchers. No key ⇒ the
 * source pill simply doesn't appear.
 *
 * Files download from `*.forgecdn.net` (on `MRPACK_ALLOWED_HOSTS`), and
 * CurseForge publishes SHA-1 only — which is the hash the launch engine
 * verifies — so `fileUsable` doesn't demand a SHA-512. Files whose
 * authors opted out of API distribution never reach this layer: the
 * shared client drops them (they can't be fetched by anyone).
 */
import { CurseForgeClient } from "@beacon/shared/curseforge-client";

import type { AddonProvider } from "../addon-provider";
import { makeAddonProvider } from "./engine";
import { launcherFetcher } from "./fetcher";

function apiKey(): string | null {
  const key = (import.meta.env.VITE_CF_API_KEY as string | undefined)?.trim();
  return key ? key : null;
}

export function curseforgeConfigured(): boolean {
  return apiKey() !== null;
}

let client: CurseForgeClient | null = null;
function curseforge(): CurseForgeClient {
  const key = apiKey();
  if (!key) {
    throw new Error(
      "CurseForge is not available in this build (no VITE_CF_API_KEY).",
    );
  }
  client ??= new CurseForgeClient({
    apiKey: key,
    fetcher: launcherFetcher,
    userAgent: "BeaconLauncher (https://beacon-mc.io)",
  });
  return client;
}

export const curseforgeAddonProvider: AddonProvider = makeAddonProvider({
  id: "curseforge",
  label: "CurseForge",
  client: curseforge,
  fileUsable: (file) => Boolean(file.hashSha1),
});
