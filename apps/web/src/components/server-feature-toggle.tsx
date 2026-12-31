"use client";

// Shared pieces for server-feature pages whose toggle applies through a
// backup + recreate (Voice, Bedrock): the warn-before-recreate delay choices,
// a compact fact tile, and the confirm dialog that collects the delay and an
// optional in-game warning before the apply.

import * as React from "react";
import { AlertTriangle, ArrowRight, Loader2 } from "lucide-react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  NativeSelect,
  Textarea,
  cn,
} from "@thoughts-on-things/beacon-ui";

export const DELAY_OPTIONS: { value: string; label: string }[] = [
  { value: "0", label: "Apply now" },
  { value: "30", label: "Warn players · 30s" },
  { value: "60", label: "Warn players · 1 min" },
  { value: "300", label: "Warn players · 5 min" },
];

export function Fact({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="rounded-block border border-border-strong bg-background/40 px-2.5 py-1.5">
      <dt className="text-2xs uppercase tracking-[0.14em] text-text-faint">
        {label}
      </dt>
      <dd
        className={cn(
          "mt-0.5 break-words text-sm text-foreground",
          mono && "font-mono text-xs",
        )}
        title={value}
      >
        {value}
      </dd>
    </div>
  );
}

export function FeatureApplyDialog({
  open,
  onOpenChange,
  enabling,
  title,
  description,
  notice,
  delaySeconds,
  onDelayChange,
  warningMessage,
  onWarningChange,
  warningPlaceholder,
  submitLabel,
  onSubmit,
  pending,
  error,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  // Enabling shows the in-game warning field and a primary (not destructive)
  // submit.
  enabling: boolean;
  title: string;
  description: string;
  notice?: React.ReactNode;
  delaySeconds: string;
  onDelayChange: (next: string) => void;
  warningMessage: string;
  onWarningChange: (next: string) => void;
  warningPlaceholder: string;
  submitLabel: string;
  onSubmit: () => void;
  pending: boolean;
  error: string | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="inline-flex items-center gap-2">
            <AlertTriangle className="size-5 text-warning" />
            {title}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {notice ? (
            <p className="rounded-block border border-border-strong bg-muted/20 px-3 py-2 text-xs text-text-secondary">
              {notice}
            </p>
          ) : null}

          <Field label="Warn players before recreate">
            <NativeSelect
              value={delaySeconds}
              onChange={(e) => onDelayChange(e.target.value)}
            >
              {DELAY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </Field>

          {enabling && delaySeconds !== "0" ? (
            <Field
              label="In-game warning message"
              hint="Shown to online players during the countdown. Optional."
            >
              <Textarea
                value={warningMessage}
                onChange={(e) => onWarningChange(e.target.value)}
                maxLength={200}
                rows={2}
                placeholder={warningPlaceholder}
              />
            </Field>
          ) : null}

          {error ? (
            <p
              role="alert"
              className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
            >
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={pending}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant={enabling ? "primary" : "destructive"}
            onClick={onSubmit}
            disabled={pending}
          >
            {pending ? (
              <Loader2 className="animate-(--animate-block-spin)" />
            ) : (
              <ArrowRight />
            )}
            {pending ? "Applying..." : submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
