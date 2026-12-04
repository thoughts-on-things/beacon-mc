"use client";

import * as React from "react";
import { BookmarkPlus, Loader2 } from "lucide-react";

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
import { Textarea } from "@thoughts-on-things/beacon-ui";

import { saveCurrentAsLoadout } from "@/lib/actions/loadouts";

export function SaveCurrentButton({
  defaultName,
}: {
  defaultName?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await saveCurrentAsLoadout(null, formData);
      if (result.ok) setOpen(false);
      else setError(result.error);
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="primary"
        onClick={() => setOpen(true)}
      >
        <BookmarkPlus className="size-4" />
        Save current as loadout
      </Button>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setError(null);
        }}
      >
        <DialogContent>
          <form onSubmit={handleSubmit}>
            <DialogHeader>
              <DialogTitle>Snapshot current state</DialogTitle>
              <DialogDescription>
                Save the live world, mods, and env as a loadout.
              </DialogDescription>
            </DialogHeader>
            <div className="mt-4 space-y-3">
              <Field label="Name" htmlFor="loadout-name">
                <Input
                  id="loadout-name"
                  name="name"
                  defaultValue={defaultName ?? ""}
                  required
                  maxLength={80}
                  placeholder="Modded Adventure"
                  autoComplete="off"
                />
              </Field>
              <Field
                label="Description"
                htmlFor="loadout-description"
                hint="Optional."
              >
                <Textarea
                  id="loadout-description"
                  name="description"
                  maxLength={500}
                  rows={3}
                />
              </Field>
              {error ? (
                <p className="text-sm text-destructive" role="alert">
                  {error}
                </p>
              ) : null}
            </div>
            <DialogFooter className="mt-5">
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={pending}>
                {pending ? (
                  <Loader2 className="size-4 animate-(--animate-block-spin)" />
                ) : (
                  <BookmarkPlus className="size-4" />
                )}
                {pending ? "Saving..." : "Save loadout"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
