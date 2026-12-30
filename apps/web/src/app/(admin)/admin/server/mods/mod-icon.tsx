"use client";

import * as React from "react";
import { Box } from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";

// Modrinth icons are pixel-art for many plugins (block textures, item
// sprites). Honour the design system rule: anything that reads as an
// MC asset gets the `pixelated` utility so nearest-neighbour scaling
// keeps the chunky look at every size. Falls back to a generic <Box>
// when iconUrl is null OR the image fails to load (broken hash, 404).
// Client component because the `<img onError>` fallback swap needs an
// event handler: server components can't pass closures across the
// boundary, and rendering this from RSCs is fine.
export function ModIcon({
  iconUrl,
  alt,
  size = "md",
  className,
}: {
  iconUrl: string | null;
  alt: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const dim = size === "sm" ? "size-5" : "size-7";
  const tile = size === "sm" ? "size-8" : "size-10";
  return (
    <div
      className={cn(
        "grid shrink-0 place-items-center overflow-hidden rounded-block border border-border-strong bg-muted/40 shadow-(--shadow-block-sm)",
        tile,
        className,
      )}
      aria-hidden
    >
      {iconUrl ? (
        <img
          src={iconUrl}
          alt={alt}
          className={cn("pixelated", dim, "object-contain")}
          loading="lazy"
          onError={(e) => {
            // Swap to the fallback icon on load failure. Keeps the row
            // legible when Modrinth's CDN returns a 404 for a stale id.
            const img = e.currentTarget;
            img.style.display = "none";
            const fallback = img.nextElementSibling as HTMLElement | null;
            if (fallback) fallback.style.display = "block";
          }}
        />
      ) : null}
      <Box
        className={cn(dim, "text-text-faint")}
        style={iconUrl ? { display: "none" } : undefined}
      />
    </div>
  );
}
