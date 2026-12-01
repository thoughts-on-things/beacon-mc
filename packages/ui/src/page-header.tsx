import * as React from "react";

import { cn } from "./cn";

interface PageHeaderProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  className,
  ...props
}: PageHeaderProps) {
  return (
    <header
      className={cn(
        "mb-6 flex flex-col gap-3 sm:mb-7 sm:flex-row sm:items-end sm:justify-between sm:gap-6",
        className,
      )}
      {...props}
    >
      <div className="min-w-0 max-w-3xl">
        {eyebrow ? (
          <div
            className={cn(
              "mb-3 inline-flex items-center gap-1.5 rounded-block",
              "border border-primary/40 bg-primary/10 px-2.5 py-1",
              "font-pixel text-2xs uppercase tracking-[0.14em]",
              "text-accent-foreground",
              "[&_svg]:size-3.5 [&_svg]:shrink-0",
            )}
          >
            {eyebrow}
          </div>
        ) : null}
        <h1
          className={cn(
            "font-display text-3xl font-semibold leading-[1.05] text-foreground text-balance",
            "sm:text-4xl",
          )}
        >
          {title}
        </h1>
        {description ? (
          <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground text-pretty sm:text-base">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      ) : null}
    </header>
  );
}
