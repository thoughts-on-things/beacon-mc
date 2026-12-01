/**
 * The launcher's transport adapter for shared provider clients. Native
 * builds go through the Tauri http plugin (Rust, no CORS; hosts scoped in
 * capabilities/default.json); the browser preview uses global fetch
 * (Modrinth's API is CORS-open; CurseForge search from the preview may be
 * blocked by CORS, which degrades to an error state, not a crash).
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

import type { ModProviderFetcher } from "@beacon/shared/mod-provider";

import { isTauri } from "../tauri";

export const launcherFetcher: ModProviderFetcher = async (url, init) => {
  const doFetch = isTauri() ? tauriFetch : fetch;
  const res = await doFetch(url, {
    method: init.method,
    headers: init.headers,
    signal: init.signal,
    // CurseForge's bulk file lookup is a POST with a JSON body.
    ...(init.body !== undefined ? { body: init.body } : {}),
  });
  const headers: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return { status: res.status, headers, text: () => res.text() };
};
