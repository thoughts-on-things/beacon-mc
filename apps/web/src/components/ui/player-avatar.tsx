import type { CSSProperties } from "react";

import { PlayerFace, cn } from "@thoughts-on-things/beacon-ui";
import { skinSrc } from "@/lib/avatar";

/** A stable per-name gradient so a skinless avatar still reads as an identity. */
function nameTone(key: string): string {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `linear-gradient(140deg, hsl(${h} 54% 44%), hsl(${(h + 42) % 360} 50% 30%))`;
}

/**
 * A player's Minecraft face over a per-name gradient + initial. Real skins
 * render on top; an unresolvable skin (the proxy serves a transparent pixel)
 * degrades to the gradient + initial instead of a flat block. Size + ring come
 * from `className` (e.g. `size-11 ring-primary/40`).
 */
export function PlayerAvatar({
  name,
  uuid,
  className,
  glyphClassName,
}: {
  name: string;
  uuid?: string | null;
  className?: string;
  glyphClassName?: string;
}) {
  return (
    <span
      className={cn(
        "relative grid shrink-0 place-items-center overflow-hidden rounded-md ring-1 ring-border-strong",
        className,
      )}
      style={{ background: nameTone(name) } as CSSProperties}
    >
      <span className={cn("font-display font-bold leading-none text-white/90", glyphClassName)}>
        {name.charAt(0).toUpperCase()}
      </span>
      <PlayerFace
        src={skinSrc(uuid ?? name)}
        className="pixelated absolute inset-0 size-full"
        alt=""
      />
    </span>
  );
}
