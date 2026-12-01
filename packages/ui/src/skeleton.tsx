import * as React from "react";

import { cn } from "./cn";

export function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="skeleton"
      className={cn(
        "rounded bg-secondary/40 relative overflow-hidden",
        "after:absolute after:inset-0 after:bg-[linear-gradient(90deg,transparent,rgba(255,240,210,0.06)_50%,transparent)]",
        "after:bg-[length:200%_100%] after:animate-(--animate-pixel-shimmer)",
        className,
      )}
      {...props}
    />
  );
}
