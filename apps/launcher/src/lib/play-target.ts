/**
 * Resolve a beacon's active play target for Browse → Play.
 *
 * Atlas is directory-only, so the play target lives on the beacon: given a
 * directory pin's `publicUrl`, the launcher asks the beacon's own web app
 * (`GET <publicUrl>/api/play`) for its current loadout and whether it can be
 * one-click played. The launcher then dispatches a real launch from that origin
 * — no `beacon://play` deep link needed.
 *
 * Resolution is best-effort and fails FAST: a 404 (no client pack to play), an
 * unreachable host (e.g. a directory `publicUrl` that doesn't resolve in dev), or
 * malformed JSON all return null, and the caller degrades to "view on web". A
 * timeout guards against a non-routable host hanging the UI. Transport mirrors
 * `atlas.ts`/`loadout.ts`: the packaged webview has no Vite proxy and enforces
 * CORS, so a native build goes through the Tauri http plugin.
 */
import { parseActivePlayTarget, type ActivePlayTarget } from "@thoughts-on-things/beacon-protocol/play";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

import { isTauri } from "./tauri";

/** How long to wait for a beacon's `/api/play` before giving up (view on web). */
const PLAY_TARGET_TIMEOUT_MS = 6000;

export type PlayTargetAvailability =
  | { status: "play"; target: ActivePlayTarget }
  | { status: "web"; reason: "unavailable" | "unsupported" };

export function classifyActivePlayTarget(
  target: ActivePlayTarget | null,
): PlayTargetAvailability {
  if (!target) return { status: "web", reason: "unavailable" };
  if (!target.launchable) return { status: "web", reason: "unsupported" };
  return { status: "play", target };
}

/** The `/api/play` URL on a beacon's web origin. */
export function playTargetUrl(publicUrl: string): string | null {
  try {
    return new URL("/api/play", publicUrl).toString();
  } catch {
    return null;
  }
}

/**
 * Fetch + validate a beacon's active play target, or null when there's nothing
 * to launch (404), the beacon is unreachable, or the payload is malformed. Never
 * throws — the caller treats null as "view on web".
 */
export async function fetchActivePlayTarget(
  publicUrl: string | null | undefined,
  signal?: AbortSignal,
): Promise<ActivePlayTarget | null> {
  if (!publicUrl) return null;
  const url = playTargetUrl(publicUrl);
  if (!url) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PLAY_TARGET_TIMEOUT_MS);
  signal?.addEventListener("abort", () => controller.abort(), { once: true });

  const doFetch = isTauri() ? tauriFetch : fetch;
  try {
    const res = await doFetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return parseActivePlayTarget(await res.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
