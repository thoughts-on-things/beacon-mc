/**
 * Open an external URL in the user's real browser.
 *
 * In the packaged Tauri app, `window.open` is not a reliable external-browser
 * handoff, so route through the native command that validates schemes before
 * spawning the OS opener. Browser preview keeps the normal web behavior.
 */
import { invoke } from "@tauri-apps/api/core";

import { isTauri } from "./tauri";

export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauri()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }

  try {
    await invoke("open_external", { url });
  } catch (err) {
    console.warn("[beacon-launcher] external open failed", err);
  }
}
