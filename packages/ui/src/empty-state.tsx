import * as React from "react";

import { cn } from "./cn";

interface EmptyStateProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}

export function EmptyState({
  icon,
  title,
  description,
  actions,
  className,
  ...props
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border-strong bg-muted/30 p-8 text-center",
        className,
      )}
      {...props}
    >
      {icon ? (
        <div className="grid place-items-center size-11 rounded-md border border-border-strong bg-secondary/50 text-text-muted shadow-(--shadow-bevel) [&_svg]:size-5">
          {icon}
        </div>
      ) : null}
      <div className="space-y-1">
        <p className="font-display text-sm font-semibold text-foreground">{title}</p>
        {description ? (
          <p className="text-xs leading-relaxed text-muted-foreground max-w-sm">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? <div className="mt-2 flex gap-2">{actions}</div> : null}
    </div>
  );
}
