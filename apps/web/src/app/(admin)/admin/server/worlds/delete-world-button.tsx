"use client";

import * as React from "react";
import { useFormStatus } from "react-dom";
import { AlertTriangle, Trash2 } from "lucide-react";

import { deleteWorld, type WorldsActionResult } from "@/lib/actions/worlds";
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

export function DeleteWorldButton({
  name,
  status,
  open,
  onOpenChange,
}: {
  name: string;
  status: "ondisk" | "staged";
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const [result, setResult] = React.useState<WorldsActionResult | null>(null);
  const [confirmInput, setConfirmInput] = React.useState("");

  const formAction = async (formData: FormData) => {
    const res = await deleteWorld(null, formData);
    setResult(res);
    if (res.ok) {
      onOpenChange(false);
      setConfirmInput("");
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setResult(null);
          setConfirmInput("");
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="inline-flex items-center gap-2 text-destructive">
            <Trash2 className="size-5" />
            Delete &apos;{name}&apos;
          </DialogTitle>
          <DialogDescription>
            {status === "ondisk" ? (
              <>
                Removes every dimension folder for this world from disk. The
                files are first moved to a <code className="font-mono">.deleting</code>
                {" "}trail and then erased. Take a snapshot first if you might
                want this world back.
              </>
            ) : (
              <>
                Removes this staged world&apos;s seed and metadata. Nothing on disk
                changes — the world was never generated.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <form action={formAction} className="space-y-4">
          <input type="hidden" name="name" value={name} />
          <div className="flex gap-2 rounded-block border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              {status === "ondisk"
                ? "This action cannot be undone."
                : "This removes the staged metadata permanently."}
            </span>
          </div>
          <Field
            label={`Type "${name}" to confirm`}
            htmlFor={`confirm-delete-${name}`}
          >
            <Input
              id={`confirm-delete-${name}`}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              value={confirmInput}
              onChange={(e) => setConfirmInput(e.target.value)}
              placeholder={name}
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
            <SubmitButton disabled={confirmInput !== name} />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SubmitButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      variant="destructive"
      disabled={pending || disabled}
    >
      {pending ? "Deleting…" : "Delete world"}
    </Button>
  );
}
