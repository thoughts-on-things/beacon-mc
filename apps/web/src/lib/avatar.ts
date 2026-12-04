/**
 * Same-origin URL for a player's raw 64×64 skin PNG. Routes through
 * `/api/skin`, which resolves the skin from Mojang's own endpoints server-side
 * and proxies it over https (no third-party head renderer). The head itself is
 * cropped client-side by `@thoughts-on-things/beacon-ui`'s `PlayerFace` / `MinecraftHead`, so this
 * URL is size-independent. `seed` is a Minecraft username or UUID.
 */
export function skinSrc(seed: string): string {
  return `/api/skin/${encodeURIComponent(seed)}`;
}
