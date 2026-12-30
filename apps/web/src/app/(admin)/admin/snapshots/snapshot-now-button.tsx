"use client";

import * as React from "react";
import { useFormStatus } from "react-dom";
import { Archive, Camera, Settings2 } from "lucide-react";

import { startSnapshot, type SnapshotActionResult } from "@/lib/actions/snapshot";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";

// `kind` pre-selects the snapshot type when provided. `label` overrides
// the trigger button text. Both are optional: when omitted, a generic
// "Snapshot now" (full) flow is used.
interface SnapshotNowButtonProps {
  disabledReason?: string | null;
  kind?: "full" | "config";
  label?: string;
  // Overrides the kind-derived trigger style (e.g. a secondary action in the
  // onboarding card). Defaults to primary for full, secondary for config.
  variant?: "primary" | "secondary" | "outline" | "ghost";
}

export function SnapshotNowButton({
  disabledReason,
  kind = "full",
  label,
  variant,
}: SnapshotNowButtonProps) {
  const [open, setOpen] = React.useState(false);
  const [result, setResult] = React.useState<SnapshotActionResult | null>(null);

  const formAction = async (formData: FormData) => {
    const res = await startSnapshot(null, formData);
    setResult(res);
  };

  const isConfig = kind === "config";
  const buttonLabel = label ?? (isConfig ? "Back up config" : "Snapshot now");
  const ButtonIcon = isConfig ? Settings2 : Camera;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setResult(null);
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant={variant ?? (isConfig ? "secondary" : "primary")}
          disabled={Boolean(disabledReason)}
          title={disabledReason ?? undefined}
        >
          <ButtonIcon />
          {buttonLabel}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="inline-flex items-center gap-2">
            <Archive className="size-5 text-primary" />
            {isConfig ? "Back up server config" : "Take a snapshot"}
          </DialogTitle>
          <DialogDescription>
            {isConfig ? (
              <>
                Captures loader, mods, and settings: no world data, no
                downtime. Instant to take. Useful before changing settings or
                swapping mods.
              </>
            ) : (
              <>
                A <strong>full</strong> snapshot archives the world plus the
                server config. Autosave is paused during the world flush and
                re-enabled automatically; players stay connected.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <form action={formAction} className="space-y-4">
          {/* Hidden kind: set by the parent button, not editable here */}
          <input type="hidden" name="kind" value={kind} />
          <Field
            label="Name (optional)"
            htmlFor="snapshot-name"
            hint="A short label for this snapshot: shown in the library."
          >
            <Input
              id="snapshot-name"
              name="name"
              maxLength={120}
              placeholder={
                isConfig
                  ? "e.g. before enabling Fabric API override"
                  : "e.g. before installing Industrial Craft"
              }
              autoFocus
            />
          </Field>
          <Field
            label="Reason (optional)"
            htmlFor="snapshot-reason"
            hint="Stored in the audit log so the team knows why."
          >
            <Input
              id="snapshot-reason"
              name="reason"
              maxLength={200}
              placeholder={
                isConfig ? "e.g. before updating server settings" : "e.g. before a major mod update"
              }
            />
          </Field>
          {result && !result.ok ? (
            <p
              role="alert"
              className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
            >
              {result.error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <SnapshotSubmit label={isConfig ? "Back up config" : "Take snapshot"} />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SnapshotSubmit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" disabled={pending}>
      <span
        className={
          pending
            ? "inline-flex items-center [&_svg]:animate-(--animate-block-spin)"
            : "inline-flex items-center"
        }
        aria-hidden
      >
        <Camera />
      </span>
      {pending ? "Starting…" : label}
    </Button>
  );
}
