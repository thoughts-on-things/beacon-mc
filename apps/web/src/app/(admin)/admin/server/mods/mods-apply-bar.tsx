"use client";

import * as React from "react";
import { useFormStatus } from "react-dom";
import { Loader2, PackageCheck } from "lucide-react";

import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";

import { applyServerMods, type ModsApplyActionResult } from "@/lib/actions/mods";

// Apply the active loadout's SAVED server mods to the running container: a
// backup, then a recreate that fetches the new set on boot. Disabled until the
// loadout is saved (apply reconciles saved state, not an in-flight draft) — the
// loadout editor's save-then-apply model, scoped to mods.
export function ModsApplyBar({
  dirty,
  hasDrift,
  runningModsEnv,
  savedModsEnv,
}: {
  dirty: boolean;
  hasDrift: boolean;
  runningModsEnv: string;
  savedModsEnv: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [delaySeconds, setDelaySeconds] = React.useState("30");
  const [customDelaySeconds, setCustomDelaySeconds] = React.useState("120");
  const [warningMessage, setWarningMessage] = React.useState(
    "Server mods are being updated. Please prepare to reconnect.",
  );
  const [result, formAction] = React.useActionState<
    ModsApplyActionResult | null,
    FormData
  >(applyServerMods, null);

  const staged = savedModsEnv.trim();
  return (
    <>
      <Button
        type="button"
        variant="primary"
        size="sm"
        disabled={dirty || !hasDrift}
        title={
          dirty
            ? "Save first — apply reconciles the saved loadout"
            : !hasDrift
              ? "The running server already matches this loadout"
              : undefined
        }
        onClick={() => setOpen(true)}
      >
        <PackageCheck className="size-4" />
        Back up &amp; apply
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form action={formAction}>
            <DialogHeader>
              <DialogTitle>Apply server mods?</DialogTitle>
              <DialogDescription>
                This backs up the world, recreates the Minecraft container, and
                downloads the saved Modrinth projects on boot.
              </DialogDescription>
            </DialogHeader>
            <input type="hidden" name="envValue" value={staged} />
            <input type="hidden" name="reason" value="apply server mods" />
            <input
              type="hidden"
              name="delaySeconds"
              value={delaySeconds === "custom" ? customDelaySeconds : delaySeconds}
            />
            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[10rem_1fr]">
                <Field
                  label="Notify in-game"
                  htmlFor="mods-apply-delay"
                  hint="Delay before backup and recreate."
                >
                  <NativeSelect
                    id="mods-apply-delay"
                    value={delaySeconds}
                    onChange={(e) => setDelaySeconds(e.target.value)}
                  >
                    <option value="0">Now (no warning)</option>
                    <option value="30">In 30 seconds</option>
                    <option value="60">In 1 minute</option>
                    <option value="300">In 5 minutes</option>
                    <option value="900">In 15 minutes</option>
                    <option value="custom">Custom seconds</option>
                  </NativeSelect>
                </Field>
                <Field
                  label="Warning message"
                  htmlFor="mods-apply-warning"
                  hint={
                    delaySeconds === "0"
                      ? "Used only when a delay is set."
                      : "Broadcast before backup starts."
                  }
                >
                  <Input
                    id="mods-apply-warning"
                    name="warningMessage"
                    maxLength={200}
                    value={warningMessage}
                    onChange={(e) => setWarningMessage(e.target.value)}
                    disabled={delaySeconds === "0"}
                  />
                </Field>
                {delaySeconds === "custom" ? (
                  <Field
                    label="Custom delay"
                    htmlFor="mods-apply-custom-delay"
                    hint="1 to 1800 seconds."
                    className="sm:col-span-2"
                  >
                    <Input
                      id="mods-apply-custom-delay"
                      type="number"
                      min={1}
                      max={1800}
                      inputMode="numeric"
                      value={customDelaySeconds}
                      onChange={(e) => setCustomDelaySeconds(e.target.value)}
                    />
                  </Field>
                ) : null}
              </div>
              <label className="flex items-start gap-2 text-sm text-text-secondary">
                <input
                  type="checkbox"
                  name="force"
                  value="1"
                  className="mt-1 size-4 accent-primary"
                />
                Apply despite compatibility warnings from Modrinth.
              </label>
              <div className="rounded-block border border-border bg-card/60 p-3">
                <div className="font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
                  Env diff
                </div>
                <dl className="mt-2 space-y-2 text-xs">
                  <div>
                    <dt className="text-text-faint">Running now</dt>
                    <dd className="break-all font-mono text-text-secondary">
                      {runningModsEnv.trim() || '""'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-text-faint">After apply</dt>
                    <dd className="break-all font-mono text-foreground">
                      {staged || '""'}
                    </dd>
                  </div>
                </dl>
              </div>
              {result?.ok === false ? (
                <p className="text-sm text-destructive" role="alert">
                  {result.error}
                </p>
              ) : null}
            </div>
            <DialogFooter className="mt-5">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <ApplySubmitButton />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ApplySubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" disabled={pending}>
      {pending ? (
        <Loader2 className="size-4 animate-(--animate-block-spin)" />
      ) : (
        <PackageCheck className="size-4" />
      )}
      {pending ? "Starting..." : "Back up & apply"}
    </Button>
  );
}
