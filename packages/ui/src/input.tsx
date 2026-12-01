import * as React from "react";

import { cn } from "./cn";

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, type, ...props }, ref) => (
  <input
    ref={ref}
    type={type}
    data-slot="input"
    className={cn(
      "flex w-full min-w-0 rounded border border-border-strong bg-muted px-3 py-2",
      // 44px tall with 16px text on touch viewports: a comfortable tap target
      // and large enough that iOS Safari won't zoom the page on focus: then
      // the compact desktop sizing from `sm` up.
      "h-11 text-[16px] sm:h-10 sm:text-sm",
      "text-foreground placeholder:text-text-faint",
      // Sunken warm field: a soft inset shadow so text sits inside a well.
      "shadow-(--shadow-field)",
      "transition-[border-color,box-shadow]",
      "duration-(--duration-fast) ease-(--ease-standard)",
      "outline-none",
      "focus-visible:border-ring focus-visible:shadow-[inset_0_2px_4px_rgba(0,0,0,0.3),0_0_0_3px_color-mix(in_oklab,var(--color-ring)_22%,transparent)]",
      "disabled:cursor-not-allowed disabled:opacity-60",
      "file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground",
      "aria-invalid:border-destructive aria-invalid:focus-visible:shadow-[inset_0_2px_4px_rgba(0,0,0,0.3),0_0_0_3px_color-mix(in_oklab,var(--color-destructive)_25%,transparent)]",
      className,
    )}
    {...props}
  />
));
Input.displayName = "Input";
