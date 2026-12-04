"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus } from "lucide-react";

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

import { createBlankLoadout } from "@/lib/actions/loadouts";

export function NewLoadoutButton() {
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const router = useRouter();

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await createBlankLoadout(null, formData);
      if (result.ok) {
        setOpen(false);
        router.push(`/admin/server/loadouts/${result.id}`);
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => setOpen(true)}
      >
        <Plus className="size-4" />
        New loadout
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
              <DialogTitle>New loadout</DialogTitle>
              <DialogDescription>
                Name it, then customize in the editor.
              </DialogDescription>
            </DialogHeader>
            <div className="mt-4 space-y-3">
              <Field label="Name" htmlFor="new-loadout-name">
                <Input
                  id="new-loadout-name"
                  name="name"
                  required
                  maxLength={80}
                  placeholder="Hardcore Fabric Run"
                  autoComplete="off"
                />
              </Field>
              <Field
                label="Description"
                htmlFor="new-loadout-description"
                hint="Optional."
              >
                <Textarea
                  id="new-loadout-description"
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
                  <Plus className="size-4" />
                )}
                {pending ? "Creating..." : "Create & customize"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
