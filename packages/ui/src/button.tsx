import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "./cn";

const buttonVariants = cva(
  [
    "relative inline-flex items-center justify-center gap-2",
    "whitespace-nowrap font-semibold leading-none",
    "transition-[background-color,border-color,color,box-shadow,transform,filter]",
    "duration-(--duration-fast) ease-(--ease-standard)",
    "select-none rounded",
    "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
    "disabled:pointer-events-none disabled:opacity-50",
    "[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
    // A subtle 1px settle on active — the crafted descendant of the v1 2px
    // block-press, tuned not to fight the gradient/glow.
    "active:translate-y-[1px]",
  ].join(" "),
  {
    variants: {
      variant: {
        primary: [
          "gradient-primary font-bold text-primary-foreground",
          "shadow-(--shadow-block-glow)",
          "hover:brightness-[1.06] active:brightness-100",
        ].join(" "),
        secondary: [
          "border border-border-strong bg-surface text-foreground",
          "shadow-(--shadow-bevel-strong)",
          "hover:bg-[color-mix(in_oklab,var(--color-surface)_86%,white_6%)]",
          "hover:border-[color-mix(in_oklab,var(--color-border-strong)_55%,white_18%)]",
        ].join(" "),
        ghost: [
          "border border-transparent text-text-secondary",
          "hover:bg-surface hover:text-foreground",
          "active:translate-y-0",
        ].join(" "),
        outline: [
          "border border-border-strong bg-transparent text-foreground",
          "shadow-(--shadow-bevel)",
          "hover:bg-surface/60 hover:border-border-strong",
        ].join(" "),
        destructive: [
          "border border-destructive/55 bg-destructive font-bold text-destructive-foreground",
          "shadow-(--shadow-block-sm)",
          "hover:brightness-[1.05] active:brightness-100",
        ].join(" "),
        link: [
          "font-medium",
          "text-primary underline-offset-4 hover:underline",
          "active:translate-y-0",
        ].join(" "),
      },
      size: {
        sm: "h-8 rounded-(--radius-sm) px-3 text-xs",
        md: "h-10 px-4 text-sm",
        lg: "h-12 rounded-md px-6 text-base",
        icon: "h-10 w-10",
        "icon-sm": "h-8 w-8 rounded-(--radius-sm)",
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "md",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, type, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        ref={ref}
        type={asChild ? undefined : (type ?? "button")}
        data-slot="button"
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";

export { buttonVariants };
