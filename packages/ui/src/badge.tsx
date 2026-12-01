import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "./cn";

const badgeVariants = cva(
  [
    "inline-flex items-center gap-1 rounded-block px-2 py-0.5",
    "text-2xs font-semibold leading-none",
    "border whitespace-nowrap transition-colors",
    "[&_svg]:size-3 [&_svg]:shrink-0",
  ].join(" "),
  {
    variants: {
      tone: {
        neutral: "border-border-strong bg-secondary/50 text-text-secondary",
        primary:
          "border-primary/55 bg-primary/15 text-accent-foreground",
        success:
          "border-success/55 bg-success/15 text-accent-foreground",
        warning: "border-warning/55 bg-warning/15 text-warning-text",
        danger: "border-destructive/55 bg-destructive/15 text-destructive-text",
        muted: "border-border bg-muted/40 text-text-faint shadow-none",
        outline:
          "border-border-strong bg-transparent text-text-secondary shadow-none",
        gold:
          "border-mc-gold/55 bg-mc-gold/15 text-mc-gold",
        diamond:
          "border-mc-diamond/55 bg-mc-diamond/15 text-mc-diamond",
        redstone:
          "border-mc-redstone/55 bg-mc-redstone/15 text-mc-redstone",
        xp:
          "border-mc-xp/55 bg-mc-xp/15 text-mc-xp",
      },
      size: {
        sm: "h-5 px-1.5",
        md: "h-6 px-2",
      },
    },
    defaultVariants: {
      tone: "neutral",
      size: "md",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, size, ...props }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ tone, size }), className)}
      {...props}
    />
  );
}

export { badgeVariants };
