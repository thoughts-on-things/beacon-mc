/**
 * Per-server (per-instance) on-disk operations: open its folder, measure its
 * disk use, and uninstall it.
 *
 * One installed server is one hermetic folder under `<app data>/instances/<id>`
 * holding the client, mods, libraries, assets AND the game's own saves, options,
 * and screenshots (the spawn points `--gameDir` there). These wrap the Rust
 * `reveal_instance_dir`/`instance_delete`/`instance_list` commands. Off-Tauri
 * (the dev preview) the disk steps are no-ops, so `uninstallServer` still forgets
 * the library record — letting the browser exercise the remove-a-card path.
 */
import { invoke } from "@tauri-apps/api/core";

import { forgetServer } from "./library";
import { isTauri } from "./tauri";

interface LocalFileDto {
  path: string;
  sizeBytes: number;
}

/** Reveal one server's instance folder in Finder/Explorer. No-op off-Tauri. */
export async function openInstanceDir(loadoutId: string): Promise<void> {
  if (isTauri()) await invoke("reveal_instance_dir", { loadoutId });
}

/** Total on-disk bytes for one installed server, summed from its instance
 *  listing. 0 off-Tauri or when nothing is downloaded yet. */
export async function instanceSizeBytes(loadoutId: string): Promise<number> {
  if (!isTauri()) return 0;
  const files = await invoke<LocalFileDto[]>("instance_list", { loadoutId });
  return files.reduce((sum, f) => sum + f.sizeBytes, 0);
}

/**
 * Uninstall a server: delete its on-disk instance, THEN forget the library
 * entry. Disk FIRST so that if the delete throws the entry stays — the server
 * remains visible and the user can retry — rather than orphaning an invisible
 * folder that still consumes disk. Off-Tauri the disk step is a no-op, so this
 * just forgets the record. Rejects (entry kept) when the native delete fails.
 */
export async function uninstallServer(loadoutId: string): Promise<void> {
  if (isTauri()) await invoke("instance_delete", { loadoutId });
  forgetServer(loadoutId);
}

/**
 * Clear a server's re-downloadable loadout files (client, mods, libraries,
 * assets), forcing a fresh download on the next play — a repair / force-update.
 * The player's worlds, options, and packs are KEPT, and the library entry stays.
 * No-op off-Tauri (the dev preview has no instance on disk).
 */
export async function clearInstanceCache(loadoutId: string): Promise<void> {
  if (isTauri()) await invoke("instance_clear_cache", { loadoutId });
}
