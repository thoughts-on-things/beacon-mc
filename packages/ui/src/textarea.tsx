import * as React from "react";

import { cn } from "./cn";

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    data-slot="textarea"
    className={cn(
      "flex w-full min-w-0 rounded-md border border-border-strong bg-muted px-3 py-2.5",
      "text-sm leading-relaxed text-foreground placeholder:text-text-faint",
      "shadow-(--shadow-field) resize-y min-h-24",
      "transition-[border-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard)",
      "outline-none",
      "focus-visible:border-ring focus-visible:shadow-[inset_0_2px_4px_rgba(0,0,0,0.3),0_0_0_3px_color-mix(in_oklab,var(--color-ring)_22%,transparent)]",
      "disabled:cursor-not-allowed disabled:opacity-60",
      "aria-invalid:border-destructive",
      className,
    )}
    {...props}
  />
));
Textarea.displayName = "Textarea";
