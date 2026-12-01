import * as React from "react";

import { cn } from "./cn";

interface SectionLabelProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Small ordinal shown on the left, e.g. "01". */
  index?: string;
  /** The section name shown on the right. */
  label: string;
}

/**
 * `SectionLabel` is a marketing section header. A left-aligned ordinal, a
 * hair rule that fills the row, and the right-aligned section name. Tracks
 * the "block & pixel" cadence used down the public pages.
 */
export function SectionLabel({
  index,
  label,
  className,
  ...props
}: SectionLabelProps) {
  return (
    <div
      data-slot="section-label"
      className={cn("flex items-center gap-3", className)}
      {...props}
    >
      {index ? (
        <span className="font-mono text-2xs tracking-[0.22em] text-text-faint">
          {index}
        </span>
      ) : null}
      <span className="h-px flex-1 bg-border-strong" />
      <span className="font-pixel text-2xs uppercase tracking-[0.14em] text-text-muted">
        {label}
      </span>
    </div>
  );
}
