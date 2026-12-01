import * as React from "react";

import { cn } from "./cn";

export type StatusTone = "online" | "offline" | "warning" | "neutral";

const TONE_BG: Record<StatusTone, string> = {
  online: "bg-success",
  offline: "bg-destructive",
  warning: "bg-warning",
  neutral: "bg-text-faint",
};

const TONE_HALO: Record<StatusTone, string> = {
  online:
    "shadow-[0_0_0_1px_color-mix(in_oklab,var(--color-success)_40%,transparent),0_0_0_4px_color-mix(in_oklab,var(--color-success)_22%,transparent)]",
  offline:
    "shadow-[0_0_0_1px_color-mix(in_oklab,var(--color-destructive)_40%,transparent),0_0_0_4px_color-mix(in_oklab,var(--color-destructive)_22%,transparent)]",
  warning:
    "shadow-[0_0_0_1px_color-mix(in_oklab,var(--color-warning)_40%,transparent),0_0_0_4px_color-mix(in_oklab,var(--color-warning)_22%,transparent)]",
  neutral: "",
};

interface StatusDotProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: StatusTone;
  pulse?: boolean;
  size?: "xs" | "sm" | "md";
}

export function StatusDot({
  tone = "neutral",
  pulse = false,
  size = "sm",
  className,
  ...props
}: StatusDotProps) {
  const dim =
    size === "xs" ? "size-1.5" : size === "md" ? "size-2.5" : "size-2";
  return (
    <span
      data-slot="status-dot"
      className={cn("relative inline-flex shrink-0", dim, className)}
      {...props}
    >
      {pulse ? (
        <span
          className={cn(
            "absolute inset-0 rounded-full opacity-70",
            "animate-(--animate-pixel-pulse)",
            TONE_BG[tone],
          )}
        />
      ) : null}
      <span
        className={cn(
          "relative inline-block size-full rounded-full",
          TONE_BG[tone],
          TONE_HALO[tone],
        )}
      />
    </span>
  );
}
