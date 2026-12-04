"use client";

import * as React from "react";
import { Sparkles } from "lucide-react";

import {
  setWorldMetadata,
  type SetWorldMetadataResult,
  type WorldMetadataView,
} from "@/lib/actions/worlds";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@thoughts-on-things/beacon-ui";

import {
  MetadataFieldsEditor,
  type DraftField,
} from "./metadata-fields-editor";

export function EditDetailsButton({
  name,
  initial,
  open,
  onOpenChange,
}: {
  name: string;
  initial: WorldMetadataView;
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DialogContent className="max-w-2xl">
        {open ? (
          <EditDetailsForm
            name={name}
            initial={initial}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function EditDetailsForm({
  name,
  initial,
  onClose,
}: {
  name: string;
  initial: WorldMetadataView;
  onClose: () => void;
}) {
  const [description, setDescription] = React.useState(initial.description ?? "");
  const [fields, setFields] = React.useState<DraftField[]>(() =>
    initial.fields.map((f, i) => ({
      id: `init-${i}`,
      label: f.label,
      value: f.value,
    })),
  );
  const [error, setError] = React.useState<string | null>(null);
  const [pending, startTransition] = React.useTransition();

  const handleSave = () => {
    startTransition(async () => {
      const trimmed = fields
        .map((f) => ({ label: f.label.trim(), value: f.value.trim() }))
        .filter((f) => f.label.length > 0 && f.value.length > 0);
      const res: SetWorldMetadataResult = await setWorldMetadata({
        name,
        description: description.trim() ? description.trim() : null,
        fields: trimmed,
      });
      if (res.ok) {
        onClose();
      } else {
        setError(res.error);
      }
    });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="inline-flex items-center gap-2">
          <Sparkles className="size-5 text-primary" />
          World details
        </DialogTitle>
        <DialogDescription>
          Write a short blurb about this world and add any custom fields you
          want players to see. Description, theme, rules summary, Discord
          invite, anything that helps players know what they&apos;re joining.
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <MetadataFieldsEditor
          idPrefix={`details-${name}`}
          description={description}
          onDescriptionChange={setDescription}
          fields={fields}
          onFieldsChange={setFields}
        />
        {error ? (
          <p
            role="alert"
            className="rounded-block border border-destructive/40 bg-destructive/10 px-3 py-2 font-mono text-2xs text-destructive"
          >
            {error}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="primary"
          onClick={handleSave}
          disabled={pending}
        >
          {pending ? "Saving…" : "Save details"}
        </Button>
      </DialogFooter>
    </>
  );
}
