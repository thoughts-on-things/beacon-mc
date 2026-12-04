"use client";

import * as React from "react";
import { Plus, Trash2 } from "lucide-react";

import { Button } from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { Textarea } from "@thoughts-on-things/beacon-ui";

const MAX_FIELDS = 12;
const MAX_LABEL = 40;
const MAX_VALUE = 240;
const MAX_DESCRIPTION = 1200;

export type DraftField = { id: string; label: string; value: string };

export interface MetadataFieldsEditorProps {
  idPrefix: string;
  description: string;
  onDescriptionChange: (next: string) => void;
  fields: DraftField[];
  onFieldsChange: (next: DraftField[]) => void;
}

/** Shared description + custom-fields editor used by the New World and
 *  Edit details dialogs. Caller owns state — this component renders the
 *  controls and emits change events; no internal mutation. */
export function MetadataFieldsEditor({
  idPrefix,
  description,
  onDescriptionChange,
  fields,
  onFieldsChange,
}: MetadataFieldsEditorProps) {
  const idCounter = React.useRef(0);

  const addField = () => {
    if (fields.length >= MAX_FIELDS) return;
    onFieldsChange([
      ...fields,
      { id: `new-${idCounter.current++}`, label: "", value: "" },
    ]);
  };

  const removeField = (id: string) => {
    onFieldsChange(fields.filter((f) => f.id !== id));
  };

  const updateField = (
    id: string,
    patch: Partial<{ label: string; value: string }>,
  ) => {
    onFieldsChange(fields.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  };

  return (
    <>
      <Field
        label="Description"
        htmlFor={`${idPrefix}-description`}
        hint={`${description.length}/${MAX_DESCRIPTION} characters. Shows on the home page when this is the active world.`}
      >
        <Textarea
          id={`${idPrefix}-description`}
          value={description}
          maxLength={MAX_DESCRIPTION}
          rows={4}
          onChange={(e) => onDescriptionChange(e.target.value)}
          placeholder="A medieval RPG world with a custom quest line, semi-hardcore rules, and weekly events."
        />
      </Field>
      <div>
        <div className="mb-2 flex items-center justify-between gap-3">
          <div>
            <p className="font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-text-faint">
              Custom fields
            </p>
            <p className="mt-0.5 text-xs text-text-muted">
              Up to {MAX_FIELDS}. URLs (https://…) link automatically.
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={addField}
            disabled={fields.length >= MAX_FIELDS}
          >
            <Plus />
            Add field
          </Button>
        </div>
        {fields.length === 0 ? (
          <p className="rounded-block border border-dashed border-border/60 px-3 py-4 text-center text-xs text-text-faint">
            No custom fields yet. Add one to surface things like
            &quot;Theme&quot;, &quot;Started&quot;, or a Discord link.
          </p>
        ) : (
          <ul className="space-y-2">
            {fields.map((f) => (
              <li
                key={f.id}
                className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto]"
              >
                <Input
                  aria-label="Field label"
                  placeholder="Theme"
                  value={f.label}
                  maxLength={MAX_LABEL}
                  onChange={(e) =>
                    updateField(f.id, { label: e.target.value })
                  }
                />
                <Input
                  aria-label="Field value"
                  placeholder="Medieval RPG"
                  value={f.value}
                  maxLength={MAX_VALUE}
                  onChange={(e) =>
                    updateField(f.id, { value: e.target.value })
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Remove field"
                  onClick={() => removeField(f.id)}
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
