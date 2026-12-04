"use client";

import * as React from "react";
import { ChevronDown, ChevronRight, Globe2, Sparkles } from "lucide-react";

import { createWorld, type WorldsActionResult } from "@/lib/actions/worlds";
import {
  WORLD_LEVEL_TYPES,
  WORLD_LEVEL_TYPE_LABELS,
  type WorldLevelType,
} from "@beacon/shared/world-level-types";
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
import { NativeSelect } from "@thoughts-on-things/beacon-ui";
import { Switch } from "@thoughts-on-things/beacon-ui";
import { Textarea } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

import {
  MetadataFieldsEditor,
  type DraftField,
} from "./metadata-fields-editor";

const LEVEL_TYPE_OPTIONS = WORLD_LEVEL_TYPES.map((value) => ({
  value,
  label: WORLD_LEVEL_TYPE_LABELS[value],
}));

type LevelType = WorldLevelType;

export function CreateWorldButton() {
  const [open, setOpen] = React.useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => setOpen(next)}
    >
      <DialogTrigger asChild>
        <Button variant="primary">
          <Sparkles />
          New world
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        {open ? (
          <CreateWorldForm onClose={() => setOpen(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function CreateWorldForm({ onClose }: { onClose: () => void }) {
  const [name, setName] = React.useState("");
  const [seed, setSeed] = React.useState("");
  const [levelType, setLevelType] =
    React.useState<LevelType>("minecraft:normal");
  const [hardcore, setHardcore] = React.useState(false);
  const [generateStructures, setGenerateStructures] = React.useState(true);

  const [advancedOpen, setAdvancedOpen] = React.useState(false);
  const [generatorSettings, setGeneratorSettings] = React.useState("");

  const [detailsOpen, setDetailsOpen] = React.useState(false);
  const [description, setDescription] = React.useState("");
  const [fields, setFields] = React.useState<DraftField[]>([]);

  const [result, setResult] = React.useState<WorldsActionResult | null>(null);
  const [pending, startTransition] = React.useTransition();

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    startTransition(async () => {
      const res = await createWorld({
        name,
        seed: seed.trim() ? seed.trim() : undefined,
        levelType,
        hardcore,
        generateStructures,
        generatorSettings: generatorSettings.trim() || undefined,
        description: description.trim() ? description.trim() : null,
        fields,
      });
      setResult(res);
      if (res.ok) onClose();
    });
  };

  const hasAdvanced = generatorSettings.trim().length > 0;

  const hasDetails =
    description.trim().length > 0 ||
    fields.some((f) => f.label.trim().length > 0 || f.value.trim().length > 0);

  return (
    <>
      <DialogHeader>
        <DialogTitle className="inline-flex items-center gap-2">
          <Globe2 className="size-5 text-primary" />
          Stage a new world
        </DialogTitle>
        <DialogDescription>
          Records the world&apos;s generation settings — seed, type, and the
          flags baked in at first boot — without touching disk. Activate it
          later from the library row and Paper generates the world. Live rules
          like difficulty and gamemode are server-wide and live in Server
          config, not here.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={handleSubmit} className="space-y-4">
        <Field
          label="Name"
          htmlFor="world-name"
          hint="Lowercase letters, digits, underscores, hyphens. Used as itzg LEVEL and the on-disk folder name."
        >
          <Input
            id="world-name"
            name="name"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            required
            maxLength={48}
            placeholder="archipelago"
            pattern="[a-z0-9][a-z0-9_-]{0,47}"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field
          label="Seed (optional)"
          htmlFor="world-seed"
          hint="Leave blank for a random seed. Numeric or alphanumeric — Minecraft hashes either."
        >
          <Input
            id="world-seed"
            name="seed"
            autoComplete="off"
            maxLength={64}
            placeholder="-849124823"
            value={seed}
            onChange={(e) => setSeed(e.target.value)}
          />
        </Field>
        <Field
          label="World type"
          htmlFor="world-level-type"
          hint="The generator preset. Baked in when the world is created."
        >
          <NativeSelect
            id="world-level-type"
            name="levelType"
            value={levelType}
            onChange={(e) => setLevelType(e.target.value as LevelType)}
          >
            {LEVEL_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </NativeSelect>
        </Field>

        <div className="space-y-2">
          <WorldToggle
            id="world-hardcore"
            label="Hardcore"
            hint="Permadeath: a player death bans them from this world. Set at creation and can't be changed later."
            checked={hardcore}
            onCheckedChange={setHardcore}
          />
          <WorldToggle
            id="world-generate-structures"
            label="Generate structures"
            hint="Villages, strongholds, temples, and the like."
            checked={generateStructures}
            onCheckedChange={setGenerateStructures}
          />
        </div>

        <div className="rounded-block border border-border/60">
          <button
            type="button"
            onClick={() => setAdvancedOpen((v) => !v)}
            className={cn(
              "flex w-full items-center justify-between gap-3 px-3 py-2 text-left",
              "font-pixel text-xs font-semibold uppercase tracking-[0.18em] text-text-secondary",
              "transition-colors hover:bg-secondary/30",
            )}
            aria-expanded={advancedOpen}
          >
            <span className="inline-flex items-center gap-2">
              {advancedOpen ? (
                <ChevronDown className="size-4 text-text-faint" aria-hidden />
              ) : (
                <ChevronRight className="size-4 text-text-faint" aria-hidden />
              )}
              Advanced generation
              {!advancedOpen && hasAdvanced ? (
                <span className="font-sans text-2xs normal-case tracking-normal text-text-faint">
                  · custom
                </span>
              ) : null}
            </span>
            <span className="font-sans text-2xs normal-case tracking-normal text-text-faint">
              Generator settings JSON
            </span>
          </button>
          {advancedOpen ? (
            <div className="space-y-4 border-t border-border/60 p-3">
              <Field
                label="Generator settings (JSON)"
                htmlFor="world-generator-settings"
                hint="Customizes Flat / single-biome generation. Leave blank for the preset's default. Maps to itzg GENERATOR_SETTINGS."
              >
                <Textarea
                  id="world-generator-settings"
                  name="generatorSettings"
                  rows={3}
                  maxLength={2048}
                  spellCheck={false}
                  placeholder="{}"
                  value={generatorSettings}
                  onChange={(e) => setGeneratorSettings(e.target.value)}
                  className="font-mono text-xs"
                />
              </Field>
            </div>
          ) : null}
        </div>

        <div className="rounded-block border border-border/60">
          <button
            type="button"
            onClick={() => setDetailsOpen((v) => !v)}
            className={cn(
              "flex w-full items-center justify-between gap-3 px-3 py-2 text-left",
              "font-pixel text-xs font-semibold uppercase tracking-[0.18em] text-text-secondary",
              "transition-colors hover:bg-secondary/30",
            )}
            aria-expanded={detailsOpen}
          >
            <span className="inline-flex items-center gap-2">
              {detailsOpen ? (
                <ChevronDown className="size-4 text-text-faint" aria-hidden />
              ) : (
                <ChevronRight className="size-4 text-text-faint" aria-hidden />
              )}
              Details (optional)
              {!detailsOpen && hasDetails ? (
                <span className="font-sans text-2xs normal-case tracking-normal text-text-faint">
                  · filled in
                </span>
              ) : null}
            </span>
            <span className="font-sans text-2xs normal-case tracking-normal text-text-faint">
              Description + custom fields shown on the home page
            </span>
          </button>
          {detailsOpen ? (
            <div className="space-y-4 border-t border-border/60 p-3">
              <MetadataFieldsEditor
                idPrefix="create-world"
                description={description}
                onDescriptionChange={setDescription}
                fields={fields}
                onFieldsChange={setFields}
              />
            </div>
          ) : null}
        </div>

        {result && !result.ok ? (
          <p
            role="alert"
            className="rounded-block border border-destructive/40 bg-destructive/10 px-3 py-2 font-mono text-2xs text-destructive"
          >
            {result.error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? "Staging…" : "Stage world"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function WorldToggle({
  id,
  label,
  hint,
  checked,
  onCheckedChange,
}: {
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
}) {
  return (
    <label
      htmlFor={id}
      className="flex items-start justify-between gap-3 rounded-block border border-border-strong bg-card/40 px-3 py-2.5"
    >
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        <span className="mt-0.5 block text-xs text-text-secondary">{hint}</span>
      </span>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-label={label}
        className="mt-0.5 shrink-0"
      />
    </label>
  );
}
