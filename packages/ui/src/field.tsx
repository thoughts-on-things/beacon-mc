import * as React from "react";

import { cn } from "./cn";

interface FieldProps extends React.HTMLAttributes<HTMLDivElement> {
  label?: React.ReactNode;
  htmlFor?: string;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  optional?: boolean;
}

export function Field({
  label,
  htmlFor,
  hint,
  error,
  optional,
  className,
  children,
  ...props
}: FieldProps) {
  return (
    <div className={cn("flex flex-col gap-1.5 min-w-0", className)} {...props}>
      {label ? (
        <label
          htmlFor={htmlFor}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-text-secondary"
        >
          {label}
          {optional ? (
            <span className="font-sans text-2xs font-normal uppercase tracking-wider text-text-faint">
              optional
            </span>
          ) : null}
        </label>
      ) : null}
      {children}
      {error ? (
        <p className="text-xs leading-snug text-destructive">{error}</p>
      ) : hint ? (
        <p className="text-xs leading-snug text-text-faint">{hint}</p>
      ) : null}
    </div>
  );
}
