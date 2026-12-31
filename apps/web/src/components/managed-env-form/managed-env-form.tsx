"use client";

import * as React from "react";
import {
  ExternalLink,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  type LucideIcon,
} from "lucide-react";

import { type ManagedEnvKey } from "@beacon/shared/server-env-spec";

import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";
import { Switch } from "@thoughts-on-things/beacon-ui";
import { Textarea } from "@thoughts-on-things/beacon-ui";

import {
  buildSections,
  computeRawErrors,
  fieldUnavailableNote,
  numberRange,
  validateField,
  type FieldDef,
  type SectionDef,
} from "./sections";

export type RawEntry = { id: string; key: string; value: string };

// A non-env panel folded into the same sidebar (e.g. the loader switch).
// Its `content` carries its own
// controls and apply action — the env "Review changes" footer doesn't apply.
export type ExtraPanel = {
  id: string;
  title: string;
  description?: string;
  icon: LucideIcon;
  // Sidebar group heading this panel sits under.
  group: string;
  // Show a pending dot in the sidebar.
  changed?: boolean;
  content: React.ReactNode;
};

// Live-mode props let the form annotate each field with the container
// state behind it: "Managed" / "Pending" / "Unset" badges, the actual
// container value, and a "Clear override" affordance.
// Declarative mode (no live props) treats the form's `values` as the
// source of truth on its own — no badges, no container hints, empty
// fields render as ".env default".
export type ManagedEnvFormProps = {
  values: Record<string, string>;
  initial: Record<string, string>;
  onChange: (envKey: ManagedEnvKey, value: string) => void;
  // Live-only: the live container's currently-resolved env. When
  // provided, the form renders Managed/Container badges and the
  // "Clear override" buttons. Omit for declarative (loadout) mode.
  containerEnv?: Record<string, string>;
  // Live-only: which keys are currently managed (have an explicit
  // override on the live container).
  managedKeys?: ReadonlySet<string>;
  // Live-only: which keys the operator has marked for "clear back to
  // .env default" — the field shows a "Clearing" badge.
  clearedKeys?: ReadonlySet<string>;
  // Live-only: called when the operator clicks "Clear override".
  onReset?: (envKey: ManagedEnvKey) => void;
  // Optional: advanced raw env editor (arbitrary itzg env vars not
  // covered by the curated form). Pass entries + onChange when you want
  // it; omit to skip the section.
  rawEntries?: RawEntry[];
  onRawChange?: (next: RawEntry[]) => void;
  initialRaw?: Record<string, string>;
  // Curated keys to drop from the form. The loadout editor uses this to
  // hide LEVEL — the loadout owns the world via its dedicated worldName
  // field, and `buildLoadout` rejects LEVEL in the env map outright.
  hiddenKeys?: ReadonlySet<string>;
  // Non-env panels folded into the sidebar (renderer, snapshots, loader).
  extraPanels?: ExtraPanel[];
  // The Minecraft version the settings apply to (live container's, or the
  // loadout's pinned VERSION). Filters out settings that don't exist on that
  // release — unless they carry a value, in which case they render with a
  // "removed/added in X" warning so the operator can clear them.
  mcVersion?: string | null;
  // The env "Review changes" footer, rendered under env/advanced panels
  // only (extra panels carry their own apply action).
  footer?: React.ReactNode;
};

export function ManagedEnvForm(props: ManagedEnvFormProps) {
  const hiddenKeys = props.hiddenKeys;
  const mcVersion = props.mcVersion ?? null;
  const { values, initial } = props;
  // Sections for this server version, minus any hidden keys; sections left
  // empty are dropped so they don't show up as empty categories in the
  // sidebar. Keys that currently carry a value always keep their field, even
  // when the setting doesn't exist on this version (so it can be cleared).
  const sections = React.useMemo(() => {
    const presentKeys = new Set<string>();
    for (const [k, v] of Object.entries(values)) {
      if (v !== "") presentKeys.add(k);
    }
    for (const [k, v] of Object.entries(initial)) {
      if (v !== "") presentKeys.add(k);
    }
    const base = buildSections({ mcVersion, presentKeys });
    if (!hiddenKeys || hiddenKeys.size === 0) return base;
    return base
      .map((s) => ({
        ...s,
        fields: s.fields.filter((f) => !hiddenKeys.has(f.envKey)),
      }))
      .filter((s) => s.fields.length > 0);
  }, [hiddenKeys, mcVersion, values, initial]);

  // Per-field validation. Live mode blocks the submit if a *changed*
  // field is invalid; declarative mode just surfaces the error inline
  // (activate-time validation re-checks server-side).
  const fieldErrors = React.useMemo(() => {
    const out: Record<string, string> = {};
    for (const section of sections) {
      for (const field of section.fields) {
        const err = validateField(field, props.values[field.envKey] ?? "");
        if (err) out[field.envKey] = err;
      }
    }
    return out;
  }, [props.values, sections]);

  const rawErrors = React.useMemo(() => {
    if (!props.rawEntries) return {};
    return computeRawErrors(props.rawEntries);
  }, [props.rawEntries]);

  // One category visible at a time, chosen from the sidebar. Splitting the
  // ~60 settings into a single scrollable column was a wall of inputs; this
  // keeps each category a glance away and the panel short.
  const hasRaw = Boolean(props.rawEntries && props.onRawChange);

  // Which fields differ from their initial value (or are being cleared) —
  // drives the per-category "pending" dot in the sidebar.
  const changedFields = React.useMemo(() => {
    const set = new Set<string>();
    for (const section of sections) {
      for (const field of section.fields) {
        const cleared = props.clearedKeys?.has(field.envKey) ?? false;
        const changed =
          (props.values[field.envKey] ?? "") !==
          (props.initial[field.envKey] ?? "");
        if (cleared || changed) set.add(field.envKey);
      }
    }
    return set;
  }, [props.values, props.initial, props.clearedKeys, sections]);

  const rawChanged = React.useMemo(() => {
    if (!hasRaw) return false;
    const init = props.initialRaw ?? {};
    const seen = new Set<string>();
    for (const e of props.rawEntries ?? []) {
      const k = e.key.trim();
      if (!k) continue;
      seen.add(k);
      if ((init[k] ?? "") !== e.value) return true;
    }
    return Object.keys(init).some((k) => !seen.has(k));
  }, [hasRaw, props.rawEntries, props.initialRaw]);

  const extraPanels = props.extraPanels ?? [];

  const [activeId, setActiveId] = React.useState<string>(
    sections[0]?.title ?? "",
  );

  const extraIds = new Set(extraPanels.map((p) => p.id));
  const idIsValid = (id: string) =>
    (id === ADVANCED_ID && hasRaw) ||
    sections.some((s) => s.title === id) ||
    extraIds.has(id);
  // Fall back to the first visible section if the chosen panel vanished
  // (e.g. a hidden key, or before the hidden set was known).
  const resolvedActiveId = idIsValid(activeId)
    ? activeId
    : sections[0]?.title ?? activeId;

  // Sidebar groups: the container env categories (+ Advanced) first, then
  // each extra panel's group in first-seen order.
  const containerItems: NavItem[] = sections.map((section) => ({
    id: section.title,
    title: section.title,
    icon: section.icon,
    count: section.fields.length,
    changed: section.fields.reduce(
      (n, f) => n + (changedFields.has(f.envKey) ? 1 : 0),
      0,
    ),
  }));
  if (hasRaw) {
    containerItems.push({
      id: ADVANCED_ID,
      title: "Advanced",
      icon: Terminal,
      count: props.rawEntries?.length ?? 0,
      changed: rawChanged ? 1 : 0,
    });
  }
  const navGroups: NavGroup[] = [
    {
      label: extraPanels.length > 0 ? "Minecraft container" : undefined,
      items: containerItems,
    },
  ];
  for (const panel of extraPanels) {
    let group = navGroups.find((g) => g.label === panel.group);
    if (!group) {
      group = { label: panel.group, items: [] };
      navGroups.push(group);
    }
    group.items.push({
      id: panel.id,
      title: panel.title,
      icon: panel.icon,
      changed: panel.changed ? 1 : 0,
    });
  }

  const activeExtra = extraPanels.find((p) => p.id === resolvedActiveId) ?? null;
  const activeSection =
    sections.find((s) => s.title === resolvedActiveId) ?? null;
  const isAdvanced = resolvedActiveId === ADVANCED_ID && hasRaw;

  return (
    // Base `grid-cols-1` is load-bearing: it pins the single-column track to
    // `minmax(0,1fr)` so it can't grow to the nav's max-content. Without it the
    // implicit `auto` track expands to the full horizontal category row, the
    // page overflows sideways, and the nav's `overflow-x-auto` never engages.
    <div className="grid grid-cols-1 gap-x-8 gap-y-5 lg:grid-cols-[13.5rem_minmax(0,1fr)] lg:items-start">
      <CategoryNav
        groups={navGroups}
        activeId={resolvedActiveId}
        onSelect={setActiveId}
      />
      <div className="min-w-0">
        {activeExtra ? (
          <PanelShell
            icon={activeExtra.icon}
            title={activeExtra.title}
            description={activeExtra.description}
          >
            {activeExtra.content}
          </PanelShell>
        ) : isAdvanced && props.rawEntries && props.onRawChange ? (
          <>
            <RawEnvEditor
              entries={props.rawEntries}
              onChange={props.onRawChange}
              errors={rawErrors}
              initialRaw={props.initialRaw ?? {}}
            />
            {props.footer ? <div className="mt-6">{props.footer}</div> : null}
          </>
        ) : activeSection ? (
          <>
            <SectionPanel section={activeSection}>
              {activeSection.fields.map((field) => (
                <SettingRow
                  key={field.envKey}
                  field={field}
                  value={props.values[field.envKey] ?? ""}
                  initialValue={props.initial[field.envKey] ?? ""}
                  onChange={(v) => props.onChange(field.envKey, v)}
                  onReset={
                    props.onReset
                      ? () => props.onReset?.(field.envKey)
                      : undefined
                  }
                  managed={props.managedKeys?.has(field.envKey) ?? false}
                  clearing={props.clearedKeys?.has(field.envKey) ?? false}
                  containerValue={
                    props.containerEnv
                      ? props.containerEnv[field.envKey] ?? null
                      : undefined
                  }
                  error={fieldErrors[field.envKey] ?? null}
                  unavailableNote={fieldUnavailableNote(field, mcVersion)}
                />
              ))}
            </SectionPanel>
            {props.footer ? <div className="mt-6">{props.footer}</div> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

// ---- pieces ----

const ADVANCED_ID = "__advanced__";

type NavItem = {
  id: string;
  title: string;
  icon: LucideIcon;
  count?: number;
  changed: number;
};
type NavGroup = { label?: string; items: NavItem[] };

function CategoryNav({
  groups,
  activeId,
  onSelect,
}: {
  groups: NavGroup[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <nav aria-label="Setting categories" className="min-w-0 lg:sticky lg:top-4">
      <div className="flex gap-1 overflow-x-auto pb-2 lg:flex-col lg:gap-3 lg:overflow-visible lg:pb-0">
        {groups.map((group, gi) => (
          <div
            key={group.label ?? `group-${gi}`}
            className="flex shrink-0 gap-1 lg:flex-col lg:gap-0.5"
          >
            {group.label ? (
              <p className="hidden px-2.5 pb-0.5 pt-1 font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint lg:block">
                {group.label}
              </p>
            ) : null}
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = item.id === activeId;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect(item.id)}
                  aria-current={active ? "true" : undefined}
                  className={cn(
                    "group flex w-full items-center gap-2 whitespace-nowrap rounded-block px-2.5 py-2 text-left text-sm font-medium transition-colors",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active
                      ? "bg-primary/12 text-foreground ring-1 ring-inset ring-primary/30"
                      : "text-text-muted hover:bg-muted/40 hover:text-foreground",
                  )}
                >
                  <Icon
                    className={cn(
                      "size-4 shrink-0",
                      active ? "text-primary" : "text-text-faint",
                    )}
                    aria-hidden
                  />
                  <span className="flex-1 truncate">{item.title}</span>
                  {item.changed > 0 ? (
                    <span
                      className="size-1.5 shrink-0 rounded-full bg-warning shadow-[0_0_6px_color-mix(in_oklab,var(--color-warning)_70%,transparent)]"
                      title={`${item.changed} pending`}
                      aria-label={`${item.changed} pending changes`}
                    />
                  ) : item.count !== undefined ? (
                    <span className="shrink-0 text-2xs tabular-nums text-text-faint">
                      {item.count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </nav>
  );
}

// Shared panel chrome: an icon + title + optional description header, then
// the panel body. Used by env section panels and the folded-in extra panels.
function PanelShell({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-4">
      <header>
        <h3 className="inline-flex items-center gap-2 font-display text-base text-foreground">
          <Icon className="size-4 text-text-faint" aria-hidden />
          {title}
        </h3>
        {description ? (
          <p className="mt-1 text-sm text-text-secondary">{description}</p>
        ) : null}
      </header>
      {children}
    </section>
  );
}

function SectionPanel({
  section,
  children,
}: {
  section: SectionDef;
  children: React.ReactNode;
}) {
  return (
    <PanelShell
      icon={section.icon}
      title={section.title}
      description={section.description}
    >
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">{children}</div>
    </PanelShell>
  );
}

function SettingRow({
  field,
  value,
  initialValue,
  onChange,
  onReset,
  managed,
  clearing,
  // Live mode: container value or null (not set). Undefined ⇒ declarative
  // (no container context).
  containerValue,
  error,
  // Set when the setting doesn't exist on the server's version (removed or
  // not yet added) but still carries a value the operator may want to clear.
  unavailableNote,
}: {
  field: FieldDef;
  value: string;
  initialValue: string;
  onChange: (v: string) => void;
  onReset?: () => void;
  managed: boolean;
  clearing: boolean;
  containerValue: string | null | undefined;
  error: string | null;
  unavailableNote: string | null;
}) {
  const live = containerValue !== undefined;
  const pending = live && (clearing || value !== initialValue);
  const showManagedBadge = live && managed && !clearing;
  // Declarative mode: an empty value reads as "use .env default".
  const declarativeDefault = !live && value === "" && field.mcDefault !== undefined;
  const unset = live && containerValue === null && !managed;

  return (
    <Field
      label={
        <span className="inline-flex flex-wrap items-center gap-2">
          {field.label}
          {unavailableNote ? (
            <Badge tone="danger" size="sm">
              {field.gameRule
                ? "Now a game rule"
                : field.removedInMinecraft
                ? `Removed in ${field.removedInMinecraft}`
                : `Requires ${field.sinceMinecraft}+`}
            </Badge>
          ) : field.upcoming ? (
            <Badge tone="warning" size="sm">
              Upcoming {field.upcoming}
            </Badge>
          ) : field.sinceMinecraft ? (
            <Badge tone="muted" size="sm">
              {field.sinceMinecraft}+
            </Badge>
          ) : null}
          {showManagedBadge ? (
            <Badge tone="primary" size="sm">
              Managed
            </Badge>
          ) : null}
          {clearing ? (
            <Badge tone="warning" size="sm">
              Clearing
            </Badge>
          ) : pending ? (
            <Badge tone="warning" size="sm">
              Pending
            </Badge>
          ) : unset ? (
            <Badge tone="muted" size="sm">
              Unset
            </Badge>
          ) : declarativeDefault ? (
            <Badge tone="muted" size="sm">
              Default
            </Badge>
          ) : null}
        </span>
      }
      htmlFor={`field-${field.envKey}`}
      error={error ?? undefined}
      hint={
        <RowHint
          field={field}
          containerValue={containerValue}
          managed={managed}
          clearing={clearing}
          onReset={onReset}
          unavailableNote={unavailableNote}
        />
      }
    >
      <FieldInput field={field} value={value} onChange={onChange} />
    </Field>
  );
}

function RowHint({
  field,
  containerValue,
  managed,
  clearing,
  onReset,
  unavailableNote,
}: {
  field: FieldDef;
  containerValue: string | null | undefined;
  managed: boolean;
  clearing: boolean;
  onReset?: () => void;
  unavailableNote: string | null;
}) {
  const unavailable = unavailableNote ? (
    <span className="block text-warning">{unavailableNote}</span>
  ) : null;
  // Declarative mode: container context isn't meaningful. Just the
  // field's own description + MC default hint.
  if (containerValue === undefined) {
    return (
      <span>
        {unavailable}
        {field.description ? <span>{field.description}</span> : null}
        {field.mcDefault ? (
          <>
            {field.description ? " · " : null}
            Minecraft default <code className="font-mono">{field.mcDefault}</code>
          </>
        ) : null}
        <FieldMeta field={field} />
      </span>
    );
  }

  return (
    <span>
      {unavailable}
      {field.description ? <span>{field.description} · </span> : null}
      {containerValue !== null ? (
        <span>
          Container: <code className="font-mono">{containerValue}</code>
          {managed && !clearing && onReset ? (
            <button
              type="button"
              onClick={onReset}
              className="ml-2 inline-flex items-center gap-1 text-text-faint underline decoration-dotted underline-offset-2 hover:text-foreground"
            >
              <RefreshCw className="size-3" /> Clear override
            </button>
          ) : null}
        </span>
      ) : (
        <span className="text-text-faint">
          Not set on the container
          {field.mcDefault ? (
            <>
              {" · Minecraft default "}
              <code className="font-mono">{field.mcDefault}</code>
            </>
          ) : null}
        </span>
      )}
      <FieldMeta field={field} />
    </span>
  );
}

// The provenance footer: which server.properties key this maps to (linked to
// the wiki) and whether it only takes effect on a freshly generated world.
function FieldMeta({ field }: { field: FieldDef }) {
  const worldCreate = field.appliesAt === "world-create";
  if (!field.property && !worldCreate) return null;
  return (
    <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-text-faint">
      {worldCreate ? <span>Applies to new worlds only.</span> : null}
      {field.property ? (
        field.docsUrl ? (
          <a
            href={field.docsUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 underline decoration-dotted underline-offset-2 hover:text-foreground"
          >
            <code className="font-mono">{field.property}</code>
            <ExternalLink className="size-3" aria-hidden />
          </a>
        ) : (
          <code className="font-mono">{field.property}</code>
        )
      ) : null}
    </span>
  );
}

function FieldInput({
  field,
  value,
  onChange,
}: {
  field: FieldDef;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = `field-${field.envKey}`;
  if (field.kind.type === "text") {
    return (
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={field.kind.maxLength}
      />
    );
  }
  if (field.kind.type === "textarea") {
    return (
      <Textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={field.kind.maxLength}
        rows={2}
      />
    );
  }
  if (field.kind.type === "number") {
    const { min, max } = numberRange(field.envKey);
    return (
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        value={value}
        min={min}
        max={max}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  if (field.kind.type === "select") {
    const options = field.kind.options;
    const hasMatch = options.some((o) => o.value === value);
    return (
      <NativeSelect
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {!hasMatch ? (
          <option value={value}>
            {value === "" ? "— default —" : value}
          </option>
        ) : null}
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </NativeSelect>
    );
  }
  // boolean
  const trueValue = field.kind.trueValue ?? "TRUE";
  const falseValue = field.kind.falseValue ?? "FALSE";
  // An unset field shows its Minecraft default rather than reading as
  // "off". Same trick the live form used: keeps PVP / mob spawning
  // switches honest.
  const checked =
    value !== "" ? value === trueValue : field.mcDefault === trueValue;
  return (
    <div className="flex items-center gap-3">
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={(next) => onChange(next ? trueValue : falseValue)}
      />
      <span className="font-mono text-2xs text-text-faint">
        {value === "" ? "default" : checked ? trueValue : falseValue}
      </span>
    </div>
  );
}

function RawEnvEditor({
  entries,
  onChange,
  errors,
  initialRaw,
}: {
  entries: RawEntry[];
  onChange: (next: RawEntry[]) => void;
  errors: Record<string, string>;
  initialRaw: Record<string, string>;
}) {
  const patch = (id: string, next: Partial<RawEntry>) =>
    onChange(entries.map((e) => (e.id === id ? { ...e, ...next } : e)));
  const remove = (id: string) => onChange(entries.filter((e) => e.id !== id));
  const add = () =>
    onChange([...entries, { id: crypto.randomUUID(), key: "", value: "" }]);

  return (
    <section className="space-y-4 border-t border-border/60 pt-6">
      <header>
        <h3 className="inline-flex items-center gap-2 font-display text-base text-foreground">
          <Terminal className="size-4 text-text-faint" aria-hidden />
          Advanced
        </h3>
        <p className="mt-1 text-sm text-text-secondary">
          Raw <code className="font-mono">itzg/minecraft-server</code> env vars
          for options the forms above don&apos;t cover. Unvalidated.
        </p>
      </header>

      {entries.length === 0 ? (
        <p className="text-sm text-text-faint">No advanced overrides set.</p>
      ) : (
        <ul className="space-y-3">
          {entries.map((entry) => {
            const error = errors[entry.id] ?? null;
            const managed = entry.key.trim() in initialRaw;
            return (
              <li key={entry.id} className="space-y-1.5">
                <div className="flex items-start gap-2">
                  <div className="grid flex-1 gap-2 sm:grid-cols-2">
                    <Input
                      aria-label="Variable name"
                      value={entry.key}
                      placeholder="ENV_VAR_NAME"
                      spellCheck={false}
                      className="font-mono"
                      onChange={(e) =>
                        patch(entry.id, {
                          key: e.target.value.toUpperCase().replace(/\s/g, ""),
                        })
                      }
                    />
                    <Input
                      aria-label="Value"
                      value={entry.value}
                      placeholder="value"
                      spellCheck={false}
                      className="font-mono"
                      onChange={(e) =>
                        patch(entry.id, { value: e.target.value })
                      }
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Remove variable"
                    onClick={() => remove(entry.id)}
                  >
                    <Trash2 />
                  </Button>
                </div>
                {managed || error ? (
                  <div className="flex items-center gap-2">
                    {managed ? (
                      <Badge tone="primary" size="sm">
                        Managed
                      </Badge>
                    ) : null}
                    {error ? (
                      <p className="text-xs leading-snug text-destructive">
                        {error}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <Button type="button" variant="outline" size="sm" onClick={add}>
        <Plus />
        Add variable
      </Button>
    </section>
  );
}
