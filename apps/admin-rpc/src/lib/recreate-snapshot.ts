// Decides when a plain recreate needs a world snapshot first.
//
// Most settings changes don't touch the world, so `lifecycle.recreate` takes
// none. A Minecraft version change does: the server converts the world on first
// boot, and an older version can't open it again.

import { classifyMinecraftVersionChange } from "@beacon/shared/minecraft-version";

export function changesMinecraftVersion(
  /** What the running container boots. */
  live: string | undefined,
  /** What the recreated one will. */
  next: string | undefined,
): boolean {
  const from = live?.trim();
  const to = next?.trim();
  if (!from || !to || from === to) return false;
  return classifyMinecraftVersionChange(from, to).kind !== "same";
}
