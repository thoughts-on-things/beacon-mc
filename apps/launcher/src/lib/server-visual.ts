/**
 * Deterministic procedural identity for a server tile — a glyph + a two-stop
 * tone derived from a stable key, so the same server always renders the same
 * icon. Directory pins carry a real published `color`; installed library entries
 * (which don't) derive theirs here. Pure + unit-tested.
 */

/** Title-case a loader id for display (`fabric` → `Fabric`, `""` → `""`). */
export function labelLoader(loader: string): string {
  if (!loader) return "";
  return loader.charAt(0).toUpperCase() + loader.slice(1);
}

/** A server's public host, from its beacon web origin — the identity a player
 *  recognises (`https://friends.beacon-mc.io` → `friends.beacon-mc.io`, a local
 *  dev origin → `localhost:3000`). Falls back to the raw string when it isn't a
 *  URL, so a card always has something to show. */
export function serverHost(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** The single-letter glyph for a server icon: its first alphanumeric character,
 *  uppercased, or `B` as a fallback. */
export function serverGlyph(name: string): string {
  const ch = [...name].find((c) => /[a-z0-9]/i.test(c));
  return (ch ?? "B").toUpperCase();
}

/** Small stable string hash → hue (0–359). */
function hashHue(key: string): number {
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = ((h << 5) + h + key.charCodeAt(i)) | 0;
  return Math.abs(h) % 360;
}

/** A stable two-stop gradient for a server icon, keyed off `key` (its id/name). */
export function serverTone(key: string): [string, string] {
  const hue = hashHue(key);
  return [`hsl(${hue} 62% 56%)`, `hsl(${(hue + 28) % 360} 58% 38%)`];
}
