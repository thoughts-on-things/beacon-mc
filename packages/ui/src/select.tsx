import * as React from "react";
import { ChevronDown } from "lucide-react";

import { cn } from "./cn";

export type NativeSelectProps = React.SelectHTMLAttributes<HTMLSelectElement>;

export const NativeSelect = React.forwardRef<
  HTMLSelectElement,
  NativeSelectProps
>(({ className, children, ...props }, ref) => (
  // Caller classes land on the wrapper — the chevron is positioned against
  // it, so a width capped only on the inner select would strand the indicator
  // at the wrapper's far edge. The select fills the wrapper and inherits text
  // sizing through preflight's `font: inherit`.
  <div className={cn("relative h-10 w-full min-w-0 text-sm", className)}>
    <select
      ref={ref}
      data-slot="select"
      className={cn(
        "flex h-full w-full appearance-none rounded border border-border-strong bg-muted px-3 pr-9",
        "text-foreground",
        "shadow-(--shadow-field)",
        "transition-[border-color,box-shadow]",
        "duration-(--duration-fast) ease-(--ease-standard)",
        "outline-none",
        "focus-visible:border-ring focus-visible:shadow-[inset_0_2px_4px_rgba(0,0,0,0.3),0_0_0_3px_color-mix(in_oklab,var(--color-ring)_22%,transparent)]",
        "disabled:cursor-not-allowed disabled:opacity-60",
        className,
      )}
      {...props}
    >
      {children}
    </select>
    <ChevronDown
      className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-text-muted"
      aria-hidden
    />
  </div>
));
NativeSelect.displayName = "NativeSelect";
