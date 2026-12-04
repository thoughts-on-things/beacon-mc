"use client";

import * as React from "react";
import { useFormStatus } from "react-dom";
import { Pencil } from "lucide-react";

import { renameWorld, type WorldsActionResult } from "@/lib/actions/worlds";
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

export function RenameWorldButton({
  name,
  open,
  onOpenChange,
}: {
  name: string;
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const [result, setResult] = React.useState<WorldsActionResult | null>(null);

  const formAction = async (formData: FormData) => {
    const res = await renameWorld(null, formData);
    setResult(res);
    if (res.ok) onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setResult(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="inline-flex items-center gap-2">
            <Pencil className="size-5 text-primary" />
            Rename &apos;{name}&apos;
          </DialogTitle>
          <DialogDescription>
            Renames every dimension folder on disk
            (<code className="font-mono">{name}</code>,{" "}
            <code className="font-mono">{name}_nether</code>,{" "}
            <code className="font-mono">{name}_the_end</code>). The active
            world cannot be renamed: activate a different world first.
          </DialogDescription>
        </DialogHeader>
        <form action={formAction} className="space-y-4">
          <input type="hidden" name="from" value={name} />
          <Field label="New name" htmlFor={`rename-to-${name}`}>
            <Input
              id={`rename-to-${name}`}
              name="to"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              required
              maxLength={48}
              pattern="[a-z0-9][a-z0-9_-]{0,47}"
              defaultValue={name}
            />
          </Field>
          {result && !result.ok ? (
            <p
              role="alert"
              className="rounded-block border border-destructive/40 bg-destructive/10 px-3 py-2 font-mono text-2xs text-destructive"
            >
              {result.error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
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
      {pending ? "Renaming…" : "Rename"}
    </Button>
  );
}
