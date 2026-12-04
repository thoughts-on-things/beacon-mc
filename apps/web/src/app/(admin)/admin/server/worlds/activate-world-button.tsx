"use client";

import * as React from "react";
import { useFormStatus } from "react-dom";
import { AlertTriangle, Play } from "lucide-react";

import {
  activateWorldFromForm,
  type WorldsActivateResult,
} from "@/lib/actions/worlds";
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

export function ActivateWorldButton({
  name,
  activeName,
  staged,
}: {
  name: string;
  activeName: string;
  staged: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [result, setResult] = React.useState<WorldsActivateResult | null>(null);

  const formAction = async (formData: FormData) => {
    const res = await activateWorldFromForm(null, formData);
    // Success path redirects via the server action; the dialog component
    // unmounts before we get here. A returned object means the server
    // didn't redirect, which only happens on failure.
    setResult(res);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setResult(null);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm">
          <Play />
          Activate
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="inline-flex items-center gap-2">
            <Play className="size-5 text-primary" />
            Activate world &apos;{name}&apos;
          </DialogTitle>
          <DialogDescription>
            Replaces <strong>{activeName}</strong> as the live world. A safety
            snapshot of the current world is taken first, then the Minecraft
            container is recreated with <code className="font-mono">LEVEL={name}</code>
            {staged
              ? " plus the seed and generation settings you staged. Paper generates the world on first boot."
              : ". Players are disconnected for the duration."}
          </DialogDescription>
        </DialogHeader>
        <form action={formAction} className="space-y-4">
          <input type="hidden" name="name" value={name} />
          <Field
            label="Heads-up delay (seconds, optional)"
            htmlFor={`activate-delay-${name}`}
            hint="Broadcast a countdown to players before the swap. 0 disables the warning."
          >
            <Input
              id={`activate-delay-${name}`}
              name="delaySeconds"
              type="number"
              min={0}
              max={1800}
              defaultValue={30}
              inputMode="numeric"
            />
          </Field>
          <Field
            label="Warning message (optional)"
            htmlFor={`activate-warning-${name}`}
          >
            <Input
              id={`activate-warning-${name}`}
              name="warningMessage"
              maxLength={200}
              placeholder={`Switching to world ${name} in {seconds}s…`}
            />
          </Field>
          {result && !result.ok ? (
            <p
              role="alert"
              className="rounded-block border border-destructive/40 bg-destructive/10 px-3 py-2 font-mono text-2xs text-destructive"
            >
              {result.error}
            </p>
          ) : (
            <div className="flex gap-2 rounded-block border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                The container will fully recreate. Online players will be
                disconnected and the map URL will repaint for the new world.
              </span>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <SubmitButton />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" disabled={pending}>
      {pending ? "Activating…" : "Activate world"}
    </Button>
  );
}
