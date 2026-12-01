"use client";

import type * as React from "react";
import { useFormStatus } from "react-dom";
import { Loader2 } from "lucide-react";

import { Button, type ButtonProps } from "./button";

// A submit button wired to the enclosing form's pending state: while the
// server action runs it disables itself and swaps in a spinner so a slow
// round-trip never looks like a dead click. In a form with several submit
// buttons (each with its own `formAction`), every one locks but only the one
// that was pressed shows the spinner.
export function SubmitButton({
  children,
  pendingLabel,
  disabled,
  ...props
}: ButtonProps & { pendingLabel?: React.ReactNode }) {
  const { pending, action } = useFormStatus();
  const pressed =
    pending && (typeof props.formAction !== "function" || action === props.formAction);
  return (
    <Button type="submit" disabled={pending || disabled} {...props}>
      {pressed ? (
        <>
          <Loader2 className="animate-spin" aria-hidden />
          {pendingLabel ?? children}
        </>
      ) : (
        children
      )}
    </Button>
  );
}
