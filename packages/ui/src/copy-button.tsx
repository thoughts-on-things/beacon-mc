"use client";

import * as React from "react";
import { Check, Copy, X } from "lucide-react";

import { cn } from "./cn";
import { Button, type ButtonProps } from "./button";

interface CopyButtonProps extends Omit<ButtonProps, "onClick" | "children"> {
  value: string;
  label?: string;
  successLabel?: string;
  errorLabel?: string;
  iconOnly?: boolean;
}

type CopyState = "idle" | "copied" | "error";

export function CopyButton({
  value,
  label = "Copy",
  successLabel = "Copied",
  errorLabel = "Failed",
  iconOnly = false,
  className,
  variant = "secondary",
  size = "sm",
  ...props
}: CopyButtonProps) {
  const [state, setState] = React.useState<CopyState>("idle");
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  async function handleCopy() {
    if (timer.current) clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("error");
    }
    timer.current = setTimeout(() => setState("idle"), 1600);
  }

  const Icon = state === "copied" ? Check : state === "error" ? X : Copy;
  const text =
    state === "copied" ? successLabel : state === "error" ? errorLabel : label;

  return (
    <Button
      type="button"
      variant={variant}
      size={iconOnly ? "icon-sm" : size}
      aria-live="polite"
      onClick={handleCopy}
      className={cn(
        state === "copied" && "border-primary/50 text-primary",
        state === "error" && "border-destructive/50 text-destructive",
        className,
      )}
      {...props}
    >
      <Icon />
      {!iconOnly ? <span>{text}</span> : <span className="sr-only">{text}</span>}
    </Button>
  );
}
