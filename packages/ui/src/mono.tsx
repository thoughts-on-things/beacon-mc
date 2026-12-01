import * as React from "react";

import { cn } from "./cn";

/**
 * `Mono`: the small, tracked-out pixel caption (Silkscreen — the Minecraft
 * nod) used for eyebrows, section captions, and tiny status labels across the
 * surfaces. Renders an inline `<span>`; pass `className` to recolour or resize.
 * For inline DATA readouts (TPS, versions, byte counts) reach for `font-mono`
 * (Space Mono) directly instead.
 */
export function Mono({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="mono"
      className={cn(
        "font-pixel text-2xs uppercase leading-none tracking-[0.08em] text-text-faint",
        className,
      )}
      {...props}
    />
  );
}
