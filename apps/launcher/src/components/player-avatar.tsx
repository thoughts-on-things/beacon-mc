import { PlayerFace } from "@thoughts-on-things/beacon-ui";
import { useEffect, useState, type CSSProperties } from "react";

import { skinUrl } from "../lib/atlas";
import { serverTone } from "../lib/server-visual";

/**
 * The signed-in player's Minecraft face — the same skin source the web/atlas
 * player faces use (Atlas's `/api/skin` proxy → `@thoughts-on-things/beacon-ui` PlayerFace crop),
 * so the launcher's profile icon matches the web header.
 *
 * We probe the skin first and only render the face once a REAL skin loads (a
 * valid skin is 64px wide; Atlas answers an unknown player with a 1×1 fallback).
 * Until then — and on any miss or if Atlas is unreachable — we show the tone
 * glyph (the username initial on a deterministic gradient), so the avatar
 * degrades to the old look instead of an empty/black tile. PlayerFace reuses the
 * already-loaded image from cache, so the probe costs no extra download. Box
 * size + shape come from the `.av` class in context (sidebar 26px / settings
 * 38px), so this stays drop-in.
 */
export function PlayerAvatar({
  username,
  uuid,
  className,
}: {
  username: string | null | undefined;
  uuid: string | null | undefined;
  className?: string;
}) {
  const initial = (username?.[0] ?? "B").toUpperCase();
  const [t1, t2] = serverTone(username ?? "Beacon");
  const style: CSSProperties = { background: `linear-gradient(140deg, ${t1}, ${t2})` };
  // Prefer the UUID (stable; Mojang's session server keys skins by it).
  const seed = uuid ?? username ?? null;
  const src = seed ? skinUrl(seed) : null;
  const ready = useRealSkin(src);

  return (
    <div className={"av" + (className ? ` ${className}` : "")} style={style}>
      {ready && src ? (
        <PlayerFace src={src} alt="" className="av-face" />
      ) : (
        <span className="av-glyph" aria-hidden>
          {initial}
        </span>
      )}
    </div>
  );
}

/** True once `src` loads as a real (≥64px-wide) skin; false while loading, on a
 *  miss (the 1×1 fallback), or on error. */
function useRealSkin(src: string | null): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    if (!src) return;
    let active = true;
    const img = new Image();
    img.onload = () => {
      if (active) setReady(img.naturalWidth >= 64);
    };
    img.onerror = () => {
      if (active) setReady(false);
    };
    img.src = src;
    return () => {
      active = false;
    };
  }, [src]);
  return ready;
}
