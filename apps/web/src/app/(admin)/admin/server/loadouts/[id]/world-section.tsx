"use client";

import * as React from "react";
import { AlertTriangle, CircleDot, Globe2, Sparkles } from "lucide-react";

import { STAGED_WORLD_NAME_PATTERN } from "@beacon/shared/worlds-service";

import { Badge } from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

import type { EditorWorld } from "./loadout-editor";

// The world picker. Options:
//   - any world already on disk or staged via the worlds page
//   - "Other…" for an arbitrary name the next activation will generate
//     (gated by STAGED_WORLD_NAME_PATTERN so it matches itzg's level
//     name rules)
//
// We don't try to create a staged-world row from here — that's
// worlds.create's job. An "Other" name persists into the loadout
// as-is and worlds.activate during the loadout op handles the rest.
const OTHER_SENTINEL = "__other__";

export function WorldSection({
  worlds,
  value,
  onChange,
}: {
  worlds: EditorWorld[];
  value: string;
  onChange: (next: string) => void;
}) {
  const knownNames = React.useMemo(
    () => new Set(worlds.map((w) => w.name.toLowerCase())),
    [worlds],
  );
  const isKnown = knownNames.has(value.toLowerCase());

  const [mode, setMode] = React.useState<"existing" | "other">(
    isKnown || value === "" ? "existing" : "other",
  );
  const [otherDraft, setOtherDraft] = React.useState(
    isKnown || value === "" ? "" : value,
  );

  const otherInvalid =
    mode === "other" &&
    otherDraft.length > 0 &&
    !STAGED_WORLD_NAME_PATTERN.test(otherDraft);

  // Keep `value` in sync as the operator switches modes / types a new
  // name. The parent stores the source-of-truth string.
  function handleModeChange(next: string) {
    if (next === OTHER_SENTINEL) {
      setMode("other");
      onChange(otherDraft);
    } else {
      setMode("existing");
      onChange(next);
    }
  }

  function handleOtherChange(next: string) {
    setOtherDraft(next);
    onChange(next);
  }

  // The dropdown value: a known name OR the sentinel when we're in
  // "other" mode. Empty string is the "(no selection)" placeholder
  // which we don't render — every loadout has a world.
  const dropdownValue = mode === "other" ? OTHER_SENTINEL : value;

  return (
    <div className="space-y-4">
      <Field label="World" htmlFor="loadout-world">
        <NativeSelect
          id="loadout-world"
          value={dropdownValue}
          onChange={(e) => handleModeChange(e.target.value)}
        >
          {worlds.length === 0 ? (
            <option value="" disabled>
              No worlds yet — pick &ldquo;Other…&rdquo; to declare one
            </option>
          ) : null}
          {worlds.map((w) => (
            <option key={w.name} value={w.name}>
              {w.name}
              {w.active ? "  (active)" : w.status === "staged" ? "  (staged)" : ""}
            </option>
          ))}
          <option value={OTHER_SENTINEL}>Other…</option>
        </NativeSelect>
      </Field>

      {mode === "other" ? (
        <Field
          label="New world name"
          htmlFor="loadout-world-other"
          hint="Lowercase letters, digits, _, -. Generates on activation."
          error={otherInvalid ? "Doesn't match the world-name rules." : undefined}
        >
          <Input
            id="loadout-world-other"
            value={otherDraft}
            onChange={(e) => handleOtherChange(e.target.value)}
            maxLength={48}
            placeholder="hardcore_run"
            autoComplete="off"
          />
        </Field>
      ) : null}

      <WorldSummary
        worlds={worlds}
        value={value}
        mode={mode}
        otherDraft={otherDraft}
      />
    </div>
  );
}

function WorldSummary({
  worlds,
  value,
  mode,
  otherDraft,
}: {
  worlds: EditorWorld[];
  value: string;
  mode: "existing" | "other";
  otherDraft: string;
}) {
  if (mode === "other") {
    return (
      <SummaryChip
        tone="muted"
        icon={<Sparkles />}
        label="Generates on activation"
        value={`LEVEL=${otherDraft || "(empty)"}`}
      />
    );
  }

  const world = worlds.find((w) => w.name === value);
  if (!world) {
    return (
      <SummaryChip
        tone="warning"
        icon={<AlertTriangle />}
        label="Unknown world"
        value={value}
        suffix="Generates on activation"
      />
    );
  }

  return (
    <SummaryChip
      tone={world.active ? "primary" : "muted"}
      icon={world.active ? <CircleDot /> : <Globe2 />}
      label={
        world.active
          ? "Live world"
          : world.status === "staged"
            ? "Staged"
            : "On disk"
      }
      value={world.name}
      badge={
        world.active ? (
          <Badge tone="success" size="sm">
            Running
          </Badge>
        ) : null
      }
    />
  );
}

function SummaryChip({
  tone,
  icon,
  label,
  value,
  badge,
  suffix,
}: {
  tone: "muted" | "primary" | "warning";
  icon: React.ReactNode;
  label: string;
  value: string;
  badge?: React.ReactNode;
  suffix?: string;
}) {
  const toneClasses =
    tone === "warning"
      ? "border-warning/40 bg-warning/8"
      : "border-border bg-muted/20";
  const labelToneClass =
    tone === "primary"
      ? "text-primary"
      : tone === "warning"
        ? "text-warning"
        : "text-text-faint";
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-block border px-3 py-2 text-xs text-text-secondary",
        toneClasses,
      )}
    >
      <span
        className={cn(
          "inline-flex items-center gap-1.5 font-pixel text-2xs uppercase tracking-[0.16em]",
          labelToneClass,
        )}
      >
        <span className="[&_svg]:size-3.5" aria-hidden>
          {icon}
        </span>
        {label}
      </span>
      <code className="font-mono text-foreground">{value}</code>
      {badge}
      {suffix ? <span className="text-text-faint">· {suffix}</span> : null}
    </div>
  );
}
