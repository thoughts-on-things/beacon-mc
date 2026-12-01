/**
 * The Modrinth `AddonProvider` for the launcher's "add your own mods" flow.
 *
 * Reuses the shared `ModrinthClient` (rate-limit aware, single-flight + TTL
 * cache) so the launcher talks to Modrinth exactly like the web admin does —
 * no beacon session or web endpoint in the loop. Modrinth's public API is
 * CORS-open, so this works in the browser preview (global fetch) and in the
 * packaged app (the Tauri http plugin, scoped in capabilities/default.json,
 * runs the request in Rust and sidesteps the webview CORS check).
 *
 * A resolved mod becomes a full `ClientModEntry` — the same trust-gated shape a
 * loadout's pack mod carries — so the launch engine installs and sha-verifies
 * it identically. The download host is always `cdn.modrinth.com`, which is on
 * the launcher's allowlist (`MRPACK_ALLOWED_HOSTS`).
 */
import { ModrinthClient } from "@beacon/shared/modrinth-client";

import type { AddonProvider } from "../addon-provider";
import { makeAddonProvider } from "./engine";
import { launcherFetcher } from "./fetcher";

let client: ModrinthClient | null = null;
function modrinth(): ModrinthClient {
  client ??= new ModrinthClient({
    fetcher: launcherFetcher,
    userAgent: "BeaconLauncher (https://beacon-mc.io)",
  });
  return client;
}

export const modrinthAddonProvider: AddonProvider = makeAddonProvider({
  id: "modrinth",
  label: "Modrinth",
  client: modrinth,
  // Modrinth always publishes both hashes; a file missing either is a
  // partial API response we refuse to install from.
  fileUsable: (file) => Boolean(file.hashSha1 && file.hashSha512),
});
