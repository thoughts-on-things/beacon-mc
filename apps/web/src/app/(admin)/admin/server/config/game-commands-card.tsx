"use client";

import * as React from "react";
import { AlertCircle, Check, Loader2, Pencil, Plus, Trash2 } from "lucide-react";

import {
  commandUsage,
  COMMAND_PARAM_TYPES,
  GAME_COMMAND_PREFIX_MAX,
  type CommandParam,
  type CommandParamType,
  type CustomCommand,
  type GameCommandConfig,
} from "@beacon/shared/game-command-service";
import {
  Badge,
  Button,
  Field,
  Input,
  NativeSelect,
  Separator,
  Switch,
  Textarea,
} from "@thoughts-on-things/beacon-ui";

import {
  deleteGameCommand,
  saveGameCommandConfig,
  upsertGameCommand,
} from "@/lib/actions/game-commands";

export type CommandDescriptor = {
  name: string;
  aliases: string[];
  summary: string;
  usage: string;
  minRole: "admin" | "player";
  source: "builtin" | "custom";
};

const SAVE_DEBOUNCE_MS = 600;
type SaveStatus = "idle" | "saving" | "saved" | "error";

export function GameCommandsPanel({
  config: initialConfig,
  builtins,
  custom: initialCustom,
}: {
  config: GameCommandConfig;
  builtins: CommandDescriptor[];
  custom: CustomCommand[];
}) {
  const [config, setConfig] = React.useState(initialConfig);
  const [custom, setCustom] = React.useState(initialCustom);

  return (
    <div className="space-y-6">
      <ConfigSection config={config} onConfig={setConfig} />

      {config.enabled ? (
        <>
          <Separator />
          <BuiltinList builtins={builtins} prefix={config.prefix} />
          <Separator />
          <CustomSection prefix={config.prefix} custom={custom} onChange={setCustom} />
        </>
      ) : null}
    </div>
  );
}

// --- Config (enable + prefix), debounced autosave -------------------------

function ConfigSection({
  config,
  onConfig,
}: {
  config: GameCommandConfig;
  onConfig: (c: GameCommandConfig) => void;
}) {
  const [status, setStatus] = React.useState<SaveStatus>("idle");
  const [error, setError] = React.useState<string | null>(null);
  const firstRender = React.useRef(true);

  React.useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    setStatus("saving");
    const timer = setTimeout(() => {
      void (async () => {
        const res = await saveGameCommandConfig(config);
        if (res.ok) {
          setStatus("saved");
          setError(null);
        } else {
          setStatus("error");
          setError(res.error);
        }
      })();
    }, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [config]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 rounded-block border border-border/60 bg-muted/30 px-3 py-2.5">
        <div>
          <p className="text-sm font-medium text-text-secondary">In-game commands</p>
          <p className="text-xs text-text-faint">
            Let players run chat commands like <code>{config.prefix}wp</code>. No client mod
            required.
          </p>
        </div>
        <Switch
          checked={config.enabled}
          onCheckedChange={(v) => onConfig({ ...config, enabled: v })}
        />
      </div>

      {config.enabled ? (
        <Field
          label="Command prefix"
          htmlFor="game-command-prefix"
          hint="The punctuation players type before a command. Default: !"
        >
          <Input
            id="game-command-prefix"
            value={config.prefix}
            maxLength={GAME_COMMAND_PREFIX_MAX}
            className="w-24"
            onChange={(e) => onConfig({ ...config, prefix: e.target.value })}
          />
        </Field>
      ) : null}

      <SaveIndicator status={status} error={error} />
    </div>
  );
}

// --- Built-in commands (read-only) ----------------------------------------

function BuiltinList({ builtins, prefix }: { builtins: CommandDescriptor[]; prefix: string }) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium text-text-secondary">Built-in commands</h3>
      <ul className="space-y-2">
        {builtins.map((c) => (
          <li
            key={c.name}
            className="flex items-start justify-between gap-3 rounded-block border border-border/60 bg-muted/20 px-3 py-2"
          >
            <div className="min-w-0">
              <code className="text-sm text-text-secondary">
                {prefix}
                {c.name}
              </code>
              {c.aliases.length > 0 ? (
                <span className="ml-2 text-xs text-text-faint">
                  aka {c.aliases.map((a) => `${prefix}${a}`).join(", ")}
                </span>
              ) : null}
              <p className="truncate text-xs text-text-faint">{c.summary}</p>
            </div>
            <RoleBadge minRole={c.minRole} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function RoleBadge({ minRole }: { minRole: "admin" | "player" }) {
  return (
    <Badge tone={minRole === "admin" ? "warning" : "muted"} size="sm">
      {minRole === "admin" ? "Admins" : "Everyone"}
    </Badge>
  );
}

// --- Custom commands ------------------------------------------------------

function CustomSection({
  prefix,
  custom,
  onChange,
}: {
  prefix: string;
  custom: CustomCommand[];
  onChange: (next: CustomCommand[]) => void;
}) {
  const [editing, setEditing] = React.useState<CustomCommand | null>(null);
  const [showForm, setShowForm] = React.useState(false);

  const startAdd = () => {
    setEditing(null);
    setShowForm(true);
  };
  const startEdit = (cmd: CustomCommand) => {
    setEditing(cmd);
    setShowForm(true);
  };
  const close = () => {
    setShowForm(false);
    setEditing(null);
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-medium text-text-secondary">Custom commands</h3>
          <p className="text-xs text-text-faint">
            Map a chat command to a server command. Player input fills typed{" "}
            <code>{"{placeholders}"}</code> only — never raw text.
          </p>
        </div>
        {!showForm ? (
          <Button type="button" variant="outline" size="sm" onClick={startAdd}>
            <Plus className="size-4" aria-hidden /> Add
          </Button>
        ) : null}
      </div>

      {custom.length === 0 && !showForm ? (
        <p className="rounded-block border border-dashed border-border/60 px-3 py-4 text-center text-xs text-text-faint">
          No custom commands yet.
        </p>
      ) : null}

      <ul className="space-y-2">
        {custom.map((c) => (
          <CustomRow
            key={c.name}
            cmd={c}
            prefix={prefix}
            onEdit={() => startEdit(c)}
            onDeleted={onChange}
          />
        ))}
      </ul>

      {showForm ? (
        <CommandForm
          prefix={prefix}
          initial={editing}
          onSaved={(next) => {
            onChange(next);
            close();
          }}
          onCancel={close}
        />
      ) : null}
    </section>
  );
}

function CustomRow({
  cmd,
  prefix,
  onEdit,
  onDeleted,
}: {
  cmd: CustomCommand;
  prefix: string;
  onEdit: () => void;
  onDeleted: (next: CustomCommand[]) => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const remove = () => {
    setBusy(true);
    void (async () => {
      const res = await deleteGameCommand(cmd.name);
      setBusy(false);
      if (res.ok) onDeleted(res.custom);
      else setError(res.error);
    })();
  };

  return (
    <li className="rounded-block border border-border/60 bg-muted/20 px-3 py-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <code className="text-sm text-text-secondary">
            {commandUsage(prefix, cmd.name, cmd.params)}
          </code>
          <p className="truncate text-xs text-text-faint">{cmd.summary}</p>
          <code className="mt-1 block truncate text-2xs text-text-faint/80">/{cmd.template}</code>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {!cmd.enabled ? (
            <Badge tone="muted" size="sm">
              Off
            </Badge>
          ) : null}
          <RoleBadge minRole={cmd.minRole} />
          <Button type="button" variant="ghost" size="icon-sm" onClick={onEdit} aria-label="Edit">
            <Pencil className="size-3.5" aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={remove}
            disabled={busy}
            aria-label="Delete"
          >
            <Trash2 className="size-3.5" aria-hidden />
          </Button>
        </div>
      </div>
      {error ? <p className="mt-1 text-xs text-destructive">{error}</p> : null}
    </li>
  );
}

// --- Add / edit form ------------------------------------------------------

type ParamDraft = {
  name: string;
  type: CommandParamType;
  required: boolean;
  label: string;
  options: string; // enum: comma-separated
  min: string;
  max: string;
};

function emptyParam(): ParamDraft {
  return { name: "", type: "word", required: true, label: "", options: "", min: "", max: "" };
}

function paramToDraft(p: CommandParam): ParamDraft {
  return {
    name: p.name,
    type: p.type,
    required: p.required !== false,
    label: p.label ?? "",
    options: p.type === "enum" ? p.options.join(", ") : "",
    min: p.type === "int" && p.min !== undefined ? String(p.min) : "",
    max: p.type === "int" && p.max !== undefined ? String(p.max) : "",
  };
}

function draftToParam(p: ParamDraft): CommandParam {
  const base = { name: p.name, required: p.required, ...(p.label.trim() ? { label: p.label.trim() } : {}) };
  switch (p.type) {
    case "word":
      return { type: "word", ...base };
    case "player":
      return { type: "player", ...base };
    case "enum":
      return {
        type: "enum",
        ...base,
        options: p.options.split(",").map((s) => s.trim()).filter(Boolean),
      };
    case "int":
      return {
        type: "int",
        ...base,
        ...(p.min.trim() !== "" ? { min: Number(p.min) } : {}),
        ...(p.max.trim() !== "" ? { max: Number(p.max) } : {}),
      };
  }
}

function CommandForm({
  prefix,
  initial,
  onSaved,
  onCancel,
}: {
  prefix: string;
  initial: CustomCommand | null;
  onSaved: (next: CustomCommand[]) => void;
  onCancel: () => void;
}) {
  const [name, setName] = React.useState(initial?.name ?? "");
  const [aliases, setAliases] = React.useState((initial?.aliases ?? []).join(", "));
  const [summary, setSummary] = React.useState(initial?.summary ?? "");
  const [minRole, setMinRole] = React.useState<"admin" | "player">(initial?.minRole ?? "admin");
  const [template, setTemplate] = React.useState(initial?.template ?? "");
  const [response, setResponse] = React.useState(initial?.response ?? "");
  const [enabled, setEnabled] = React.useState(initial?.enabled ?? true);
  const [params, setParams] = React.useState<ParamDraft[]>(
    (initial?.params ?? []).map(paramToDraft),
  );
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const updateParam = (i: number, patch: Partial<ParamDraft>) =>
    setParams((ps) => ps.map((p, idx) => (idx === i ? { ...p, ...patch } : p)));

  const submit = () => {
    setBusy(true);
    setError(null);
    const payload = {
      name: name.trim().toLowerCase(),
      aliases: aliases.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
      summary: summary.trim(),
      minRole,
      params: params.map(draftToParam),
      template: template.trim(),
      response: response.trim() ? response.trim() : null,
      enabled,
    };
    void (async () => {
      const res = await upsertGameCommand(payload);
      setBusy(false);
      if (res.ok) onSaved(res.custom);
      else setError(res.error);
    })();
  };

  return (
    <div className="space-y-4 rounded-block border border-border-strong bg-card px-3 py-3">
      <p className="text-sm font-medium text-text-secondary">
        {initial ? `Edit ${prefix}${initial.name}` : "New command"}
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" htmlFor="cmd-name" hint="The trigger word, no prefix.">
          <Input
            id="cmd-name"
            value={name}
            disabled={!!initial}
            placeholder="spawn"
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Who can run it" htmlFor="cmd-role">
          <NativeSelect
            id="cmd-role"
            value={minRole}
            onChange={(e) => setMinRole(e.target.value as "admin" | "player")}
          >
            <option value="admin">Admins only</option>
            <option value="player">Everyone</option>
          </NativeSelect>
        </Field>
      </div>

      <Field label="Summary" htmlFor="cmd-summary" hint="Shown in !help.">
        <Input
          id="cmd-summary"
          value={summary}
          placeholder="Teleport to a named location"
          onChange={(e) => setSummary(e.target.value)}
        />
      </Field>

      <Field label="Aliases" htmlFor="cmd-aliases" hint="Optional, comma-separated.">
        <Input
          id="cmd-aliases"
          value={aliases}
          placeholder="tp, go"
          onChange={(e) => setAliases(e.target.value)}
        />
      </Field>

      <ParamEditor
        params={params}
        onAdd={() => setParams((ps) => [...ps, emptyParam()])}
        onRemove={(i) => setParams((ps) => ps.filter((_, idx) => idx !== i))}
        onUpdate={updateParam}
      />

      <Field
        label="Server command"
        htmlFor="cmd-template"
        hint="Runs as the console. Use {name} for parameters and {player} for the caller."
      >
        <Textarea
          id="cmd-template"
          value={template}
          rows={2}
          placeholder="tp {player} {dest}"
          onChange={(e) => setTemplate(e.target.value)}
        />
      </Field>

      <Field label="Reply to player" htmlFor="cmd-response" hint="Optional confirmation message.">
        <Input
          id="cmd-response"
          value={response ?? ""}
          placeholder="Teleported to {dest}."
          onChange={(e) => setResponse(e.target.value)}
        />
      </Field>

      <div className="flex items-center justify-between gap-3 rounded-block border border-border/60 bg-muted/20 px-3 py-2">
        <span className="text-sm text-text-secondary">Enabled</span>
        <Switch checked={enabled} onCheckedChange={setEnabled} />
      </div>

      {error ? (
        <p className="flex items-center gap-1.5 text-xs text-destructive">
          <AlertCircle className="size-3.5 shrink-0" aria-hidden />
          {error}
        </p>
      ) : null}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="button" size="sm" onClick={submit} disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-(--animate-block-spin)" aria-hidden /> : null}
          Save command
        </Button>
      </div>
    </div>
  );
}

function ParamEditor({
  params,
  onAdd,
  onRemove,
  onUpdate,
}: {
  params: ParamDraft[];
  onAdd: () => void;
  onRemove: (i: number) => void;
  onUpdate: (i: number, patch: Partial<ParamDraft>) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-text-secondary">Parameters</span>
        <Button type="button" variant="ghost" size="sm" onClick={onAdd}>
          <Plus className="size-3.5" aria-hidden /> Add parameter
        </Button>
      </div>
      {params.length === 0 ? (
        <p className="text-xs text-text-faint">No parameters — the command runs as-is.</p>
      ) : null}
      {params.map((p, i) => (
        <div key={i} className="space-y-2 rounded-block border border-border/60 bg-muted/10 px-2.5 py-2">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Name" htmlFor={`p-name-${i}`} className="min-w-28 flex-1">
              <Input
                id={`p-name-${i}`}
                value={p.name}
                placeholder="dest"
                onChange={(e) => onUpdate(i, { name: e.target.value })}
              />
            </Field>
            <Field label="Type" htmlFor={`p-type-${i}`} className="w-28">
              <NativeSelect
                id={`p-type-${i}`}
                value={p.type}
                onChange={(e) => onUpdate(i, { type: e.target.value as CommandParamType })}
              >
                {COMMAND_PARAM_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <label className="flex items-center gap-1.5 pb-2 text-xs text-text-faint">
              <Switch checked={p.required} onCheckedChange={(v) => onUpdate(i, { required: v })} />
              Required
            </label>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="mb-1"
              onClick={() => onRemove(i)}
              aria-label="Remove parameter"
            >
              <Trash2 className="size-3.5" aria-hidden />
            </Button>
          </div>

          {p.type === "enum" ? (
            <Field label="Options" htmlFor={`p-opts-${i}`} hint="Comma-separated.">
              <Input
                id={`p-opts-${i}`}
                value={p.options}
                placeholder="hub, market, end"
                onChange={(e) => onUpdate(i, { options: e.target.value })}
              />
            </Field>
          ) : null}

          {p.type === "int" ? (
            <div className="flex gap-2">
              <Field label="Min" htmlFor={`p-min-${i}`} className="w-24">
                <Input
                  id={`p-min-${i}`}
                  value={p.min}
                  inputMode="numeric"
                  onChange={(e) => onUpdate(i, { min: e.target.value })}
                />
              </Field>
              <Field label="Max" htmlFor={`p-max-${i}`} className="w-24">
                <Input
                  id={`p-max-${i}`}
                  value={p.max}
                  inputMode="numeric"
                  onChange={(e) => onUpdate(i, { max: e.target.value })}
                />
              </Field>
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function SaveIndicator({ status, error }: { status: SaveStatus; error: string | null }) {
  return (
    <div className="flex h-4 justify-end" aria-live="polite">
      {status === "saving" ? (
        <span className="inline-flex items-center gap-1.5 text-xs text-text-faint">
          <Loader2 className="size-3.5 animate-(--animate-block-spin)" aria-hidden />
          Saving...
        </span>
      ) : status === "saved" ? (
        <span className="inline-flex items-center gap-1.5 text-xs text-success">
          <Check className="size-3.5" aria-hidden />
          Saved
        </span>
      ) : status === "error" ? (
        <span className="inline-flex items-center gap-1.5 text-xs text-destructive">
          <AlertCircle className="size-3.5 shrink-0" aria-hidden />
          {error ?? "Could not save."}
        </span>
      ) : null}
    </div>
  );
}
