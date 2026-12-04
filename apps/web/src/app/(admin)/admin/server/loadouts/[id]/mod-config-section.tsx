"use client";

import * as React from "react";
import { FileCog, Lock, Plus, Trash2 } from "lucide-react";

import {
  isSafeModConfigPath,
  modConfigEqual,
  type LoadoutModConfig,
  type ModConfigFormat,
} from "@beacon/shared/mod-config";
import { managedServerMod } from "@beacon/shared/managed-mods";
import { parseModrinthProjectsEnv } from "@beacon/shared/server-mods-service";

import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  NativeSelect,
} from "@thoughts-on-things/beacon-ui";

// The loadout editor's per-mod config section. Beacon stores only the keys an
// operator sets here and MERGES them into whatever the mod itself writes on
// disk, so defaults and hand-edits survive — only managed keys are reconciled
// (see packages/shared/src/mod-config.ts). Today the engine materializes
// `.properties` files; structured formats (json/yaml/toml) land with the typed
// editor. The section owns a rich editable draft (ordered rows, in-progress
// blanks) and emits the canonical `LoadoutModConfig` to the parent, mirroring
// how ServerModSelector owns `staged` while emitting a serialized string.

type Row = { id: string; key: string; value: string };
type EditableFile = {
  id: string;
  slug: string;
  path: string;
  // Carried through untouched: a loadout authored against a future structured
  // format round-trips its format instead of being coerced to `properties`.
  format: ModConfigFormat;
  rows: Row[];
};

// `crypto.randomUUID` is undefined in insecure contexts (a Beacon reached over
// plain HTTP on a LAN). Same guard the env editor uses.
const uid = () =>
  typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `cfg-${Math.random().toString(36).slice(2, 10)}`;

function seed(value: LoadoutModConfig): EditableFile[] {
  return value.map((file) => ({
    id: uid(),
    slug: file.slug,
    path: file.path,
    format: file.format,
    rows: Object.entries(file.values).map(([key, v]) => ({
      id: uid(),
      key,
      value: v,
    })),
  }));
}

// Editable draft -> declared state. Mirrors `sanitizeLoadoutModConfig` (minus
// the throw on an unsafe path, which the editor surfaces inline instead):
// lower-case slugs, drop empty keys/values, drop files with no managed keys.
// Emitting this keeps the parent's `modConfig` equal to the saved (sanitized)
// loadout, so an untouched draft never reads as dirty.
function toDeclared(files: EditableFile[]): LoadoutModConfig {
  const out: LoadoutModConfig = [];
  for (const file of files) {
    const slug = file.slug.trim().toLowerCase();
    const path = file.path.trim();
    if (!slug) continue;
    const values: Record<string, string> = {};
    for (const row of file.rows) {
      const key = row.key.trim();
      if (!key || row.value === "") continue;
      values[key] = row.value;
    }
    if (!path || Object.keys(values).length === 0) continue;
    out.push({ slug, path, format: file.format, values });
  }
  return out;
}

export function ModConfigSection({
  modsEnv,
  value,
  onChange,
}: {
  modsEnv: string;
  value: LoadoutModConfig;
  onChange: (next: LoadoutModConfig) => void;
}) {
  const [files, setFiles] = React.useState<EditableFile[]>(() => seed(value));
  // Last declared state we emitted (or were seeded from), so the emit effect
  // is idempotent and the resync effect only fires on a genuine external
  // change (a Reset, or the parent loading a different loadout).
  const lastEmittedRef = React.useRef<LoadoutModConfig>(value);

  React.useEffect(() => {
    const declared = toDeclared(files);
    if (!modConfigEqual(declared, lastEmittedRef.current)) {
      lastEmittedRef.current = declared;
      onChange(declared);
    }
  }, [files, onChange]);

  React.useEffect(() => {
    if (!modConfigEqual(value, lastEmittedRef.current)) {
      lastEmittedRef.current = value;
      setFiles(seed(value));
    }
  }, [value]);

  // Staged server mods are the configurable targets. Managed mods (voice chat)
  // are configured on their own feature page — the writer skips operator config
  // for them — so they're listed read-only rather than offered here.
  const staged = React.useMemo(() => {
    const seen = new Set<string>();
    const open: string[] = [];
    const managed: { slug: string; label: string }[] = [];
    for (const entry of parseModrinthProjectsEnv(modsEnv).entries) {
      const slug = entry.slug.toLowerCase();
      if (seen.has(slug)) continue;
      seen.add(slug);
      const owner = managedServerMod(slug);
      if (owner) managed.push({ slug, label: owner.label });
      else open.push(slug);
    }
    return { open, managed };
  }, [modsEnv]);

  function patchFile(id: string, patch: Partial<EditableFile>) {
    setFiles((prev) =>
      prev.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    );
  }

  function addFile() {
    const slug = staged.open[0] ?? "";
    setFiles((prev) => [
      ...prev,
      {
        id: uid(),
        slug,
        path: "",
        // The only format the engine writes today; the editor authors
        // `.properties` until structured formats land.
        format: "properties",
        rows: [{ id: uid(), key: "", value: "" }],
      },
    ]);
  }

  function removeFile(id: string) {
    setFiles((prev) => prev.filter((f) => f.id !== id));
  }

  function addRow(fileId: string) {
    setFiles((prev) =>
      prev.map((f) =>
        f.id === fileId
          ? { ...f, rows: [...f.rows, { id: uid(), key: "", value: "" }] }
          : f,
      ),
    );
  }

  function patchRow(fileId: string, rowId: string, patch: Partial<Row>) {
    setFiles((prev) =>
      prev.map((f) =>
        f.id === fileId
          ? {
              ...f,
              rows: f.rows.map((r) =>
                r.id === rowId ? { ...r, ...patch } : r,
              ),
            }
          : f,
      ),
    );
  }

  function removeRow(fileId: string, rowId: string) {
    setFiles((prev) =>
      prev.map((f) =>
        f.id === fileId
          ? { ...f, rows: f.rows.filter((r) => r.id !== rowId) }
          : f,
      ),
    );
  }

  const canAdd = staged.open.length > 0;

  return (
    <div className="space-y-4">
      <p className="text-sm text-text-secondary">
        Override a staged mod&apos;s own settings. Beacon writes only the keys
        you set and merges them into the mod&apos;s config on apply — its
        defaults and any hand-edits are kept. Today only{" "}
        <span className="font-mono">.properties</span> files are written;
        structured formats are coming.
      </p>

      {staged.managed.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 text-2xs text-text-faint">
          <Lock className="size-3" aria-hidden />
          <span>Configured on their own page:</span>
          {staged.managed.map((m) => (
            <Badge key={m.slug} tone="muted" size="sm">
              {m.label}
            </Badge>
          ))}
        </div>
      ) : null}

      {files.length === 0 ? (
        <EmptyState
          icon={<FileCog />}
          title="No mod config"
          description={
            canAdd
              ? "Add a config file to override a staged mod's settings."
              : "Stage a server mod above first, then add config for it here."
          }
        />
      ) : (
        <ul className="space-y-4">
          {files.map((file) => (
            <FileEditor
              key={file.id}
              file={file}
              openSlugs={staged.open}
              onPatch={(patch) => patchFile(file.id, patch)}
              onRemove={() => removeFile(file.id)}
              onAddRow={() => addRow(file.id)}
              onPatchRow={(rowId, patch) => patchRow(file.id, rowId, patch)}
              onRemoveRow={(rowId) => removeRow(file.id, rowId)}
            />
          ))}
        </ul>
      )}

      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={addFile}
        disabled={!canAdd}
        title={
          canAdd ? undefined : "Stage a server mod above to configure it here."
        }
      >
        <Plus className="size-4" />
        Add config file
      </Button>
    </div>
  );
}

function FileEditor({
  file,
  openSlugs,
  onPatch,
  onRemove,
  onAddRow,
  onPatchRow,
  onRemoveRow,
}: {
  file: EditableFile;
  openSlugs: string[];
  onPatch: (patch: Partial<EditableFile>) => void;
  onRemove: () => void;
  onAddRow: () => void;
  onPatchRow: (rowId: string, patch: Partial<Row>) => void;
  onRemoveRow: (rowId: string) => void;
}) {
  // Keep a stale slug selectable even if the mod was unstaged, so the file
  // doesn't silently retarget when its own option drops out of the list.
  const slugOptions = openSlugs.includes(file.slug)
    ? openSlugs
    : [file.slug, ...openSlugs].filter(Boolean);
  const pathInvalid = file.path.trim().length > 0 && !isSafeModConfigPath(file.path.trim());

  return (
    <li className="rounded-block border border-border-strong bg-muted/15 p-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-end">
        <Field label="Mod">
          <NativeSelect
            value={file.slug}
            onChange={(e) => onPatch({ slug: e.target.value })}
          >
            {slugOptions.length === 0 ? <option value="">—</option> : null}
            {slugOptions.map((slug) => (
              <option key={slug} value={slug}>
                {slug}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field
          label="Config file"
          hint="Relative to the loader's config dir."
        >
          <Input
            value={file.path}
            maxLength={200}
            spellCheck={false}
            placeholder="voicechat/voicechat-server.properties"
            onChange={(e) => onPatch({ path: e.target.value })}
            aria-invalid={pathInvalid || undefined}
          />
        </Field>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Remove config file"
          className="justify-self-end"
          onClick={onRemove}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>

      {pathInvalid ? (
        <p className="mt-1 text-2xs text-destructive" role="alert">
          No absolute paths, <span className="font-mono">..</span>, or
          backslashes.
        </p>
      ) : null}

      <ul className="mt-3 space-y-2">
        {file.rows.map((row) => (
          <li
            key={row.id}
            className="grid gap-2 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-center"
          >
            <Input
              value={row.key}
              spellCheck={false}
              placeholder="key"
              aria-label="Setting key"
              onChange={(e) => onPatchRow(row.id, { key: e.target.value })}
            />
            <Input
              value={row.value}
              spellCheck={false}
              placeholder="value"
              aria-label="Setting value"
              onChange={(e) => onPatchRow(row.id, { value: e.target.value })}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Remove setting"
              className="justify-self-end"
              onClick={() => onRemoveRow(row.id)}
            >
              <Trash2 className="size-4" />
            </Button>
          </li>
        ))}
      </ul>

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="mt-2"
        onClick={onAddRow}
      >
        <Plus className="size-4" />
        Add setting
      </Button>
    </li>
  );
}
