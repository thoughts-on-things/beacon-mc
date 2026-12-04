"use client";

import * as React from "react";
import {
  GitBranch,
  KeyRound,
  Link2,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";

import {
  CUSTOM_MOD_SOURCE_KINDS,
  CUSTOM_MOD_SOURCE_KIND_LIST,
  customModAuthHost,
  customModSpecSchema,
  describeCustomModSpec,
  type CustomModSource,
  type CustomModSourceKind,
  type RedactedCustomModCredential,
} from "@beacon/shared/custom-mods";
import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";
import { PasswordInput } from "@thoughts-on-things/beacon-ui";
import { Switch } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

import {
  addCustomMod,
  deleteCustomModCredential,
  listCustomMods,
  refreshCustomMod,
  removeCustomMod,
  saveCustomModCredential,
  type CustomModLibrary,
} from "@/lib/actions/custom-mods";

// The custom source's controls inside the server-mod browser: add a jar
// from a download URL or a GitHub release (public or private), check a
// source for a newer file, remove it, and manage the host-bound tokens
// private sources use. Staging a version happens through the normal
// browser results; `onAdded` lets the parent stage a fresh source right
// away, and `onChanged` re-runs the browser's listing.

type Panel = "none" | "add" | "manage" | "tokens";

export function CustomModManager({
  onAdded,
  onChanged,
}: {
  onAdded: (source: CustomModSource) => void;
  onChanged: () => void;
}) {
  const [panel, setPanel] = React.useState<Panel>("none");
  const [library, setLibrary] = React.useState<CustomModLibrary | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  const reload = React.useCallback(async () => {
    const result = await listCustomMods();
    if (result.ok) {
      setLibrary(result.value);
      setLoadError(null);
    } else {
      setLoadError(result.error);
    }
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    void listCustomMods().then((result) => {
      if (cancelled) return;
      if (result.ok) setLibrary(result.value);
      else setLoadError(result.error);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggle = (next: Panel) => setPanel((p) => (p === next ? "none" : next));

  return (
    <div className="mb-3 rounded-block border border-border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-xs text-text-muted">
          Jars from a download link or a GitHub release, including private
          repos. Beacon verifies and pins each file by its hash.
        </p>
        <Button
          size="sm"
          variant={panel === "add" ? "secondary" : "outline"}
          onClick={() => toggle("add")}
          aria-expanded={panel === "add"}
        >
          <Plus /> Add custom mod
        </Button>
        <Button
          size="sm"
          variant={panel === "manage" ? "secondary" : "ghost"}
          onClick={() => toggle("manage")}
          aria-expanded={panel === "manage"}
        >
          <RefreshCw /> Updates
        </Button>
        <Button
          size="sm"
          variant={panel === "tokens" ? "secondary" : "ghost"}
          onClick={() => toggle("tokens")}
          aria-expanded={panel === "tokens"}
        >
          <KeyRound /> Tokens
          {library && library.credentials.length > 0 ? (
            <Badge tone="muted" size="sm">
              {library.credentials.length}
            </Badge>
          ) : null}
        </Button>
      </div>

      {loadError ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {loadError}
        </p>
      ) : null}

      {panel === "add" ? (
        <AddForm
          credentials={library?.credentials ?? []}
          onCredentialSaved={reload}
          onAdded={(source) => {
            void reload();
            setPanel("none");
            onAdded(source);
            onChanged();
          }}
        />
      ) : null}

      {panel === "manage" && library ? (
        <SourceList
          sources={library.sources}
          onChanged={() => {
            void reload();
            onChanged();
          }}
        />
      ) : null}

      {panel === "tokens" && library ? (
        <TokenList credentials={library.credentials} onChanged={reload} />
      ) : null}
    </div>
  );
}

// ---- Add a source ----

function AddForm({
  credentials,
  onCredentialSaved,
  onAdded,
}: {
  credentials: readonly RedactedCustomModCredential[];
  onCredentialSaved: () => Promise<void>;
  onAdded: (source: CustomModSource) => void;
}) {
  const [kind, setKind] = React.useState<CustomModSourceKind>(
    CUSTOM_MOD_SOURCE_KIND_LIST[0]!.kind,
  );
  const kindInfo = CUSTOM_MOD_SOURCE_KINDS[kind];
  const [url, setUrl] = React.useState("");
  const [repo, setRepo] = React.useState("");
  const [assetPattern, setAssetPattern] = React.useState("*.jar");
  const [includePrereleases, setIncludePrereleases] = React.useState(false);
  const [name, setName] = React.useState("");
  const [credentialId, setCredentialId] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // The form is shaped by the kind's family, so a new release-hosting kind
  // (GitLab, Gitea) needs no form changes, only its registry entry.
  const draft =
    kindInfo.family === "url"
      ? { kind, url: url.trim() }
      : { kind, repo: repo.trim(), assetPattern: assetPattern.trim(), includePrereleases };
  const parsed = customModSpecSchema.safeParse(draft);
  const authHost = parsed.success ? customModAuthHost(parsed.data) : kindInfo.staticAuthHost;
  const usable = credentials.filter((c) => c.host === authHost);
  // Drop a picked credential the moment it stops matching the source host.
  const effectiveCredential = usable.some((c) => c.id === credentialId) ? credentialId : "";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the source.");
      return;
    }
    setPending(true);
    setError(null);
    const result = await addCustomMod({
      name,
      spec: parsed.data,
      credentialId: effectiveCredential || null,
    });
    setPending(false);
    if (result.ok) onAdded(result.value);
    else setError(result.error);
  }

  return (
    <form onSubmit={submit} className="mt-3 grid gap-3 border-t border-border pt-3">
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Source type">
        {CUSTOM_MOD_SOURCE_KIND_LIST.map((option) => (
          <button
            key={option.kind}
            type="button"
            role="radio"
            aria-checked={kind === option.kind}
            onClick={() => setKind(option.kind)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-block border px-2.5 py-1 text-xs font-medium transition-colors duration-(--duration-fast)",
              kind === option.kind
                ? "border-primary/55 bg-primary/15 text-accent-foreground"
                : "border-border bg-muted/30 text-text-faint hover:border-border-strong hover:text-text-secondary",
            )}
          >
            {option.family === "release" ? (
              <GitBranch className="size-3.5" />
            ) : (
              <Link2 className="size-3.5" />
            )}
            {option.label}
          </button>
        ))}
      </div>

      {kindInfo.family === "url" ? (
        <Field
          label="Jar URL"
          htmlFor="custom-mod-url"
          hint="An https:// link that downloads the .jar directly."
        >
          <Input
            id="custom-mod-url"
            type="url"
            inputMode="url"
            placeholder="https://example.com/builds/my-mod-1.2.0.jar"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            required
          />
        </Field>
      ) : (
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <Field
            label={kindInfo.repoField?.label ?? "Repository"}
            htmlFor="custom-mod-repo"
            hint={kindInfo.repoField?.hint}
          >
            <Input
              id="custom-mod-repo"
              placeholder={kindInfo.repoField?.placeholder}
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              autoComplete="off"
              required
            />
          </Field>
          <Field
            label="Release asset"
            htmlFor="custom-mod-asset"
            hint="File name; * is a wildcard."
          >
            <Input
              id="custom-mod-asset"
              value={assetPattern}
              onChange={(e) => setAssetPattern(e.target.value)}
              autoComplete="off"
            />
          </Field>
          <label className="inline-flex items-center gap-2 text-xs text-text-secondary sm:col-span-2">
            <Switch checked={includePrereleases} onCheckedChange={setIncludePrereleases} />
            Include pre-releases when checking for updates
          </label>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" htmlFor="custom-mod-name" optional>
          <Input
            id="custom-mod-name"
            placeholder="From the jar"
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field
          label="Access token"
          htmlFor="custom-mod-credential"
          hint={
            authHost
              ? `Needed for private sources. Only sent to ${authHost}.`
              : "Needed for private sources."
          }
        >
          <NativeSelect
            id="custom-mod-credential"
            value={effectiveCredential}
            onChange={(e) => setCredentialId(e.target.value)}
          >
            <option value="">None (public)</option>
            {usable.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </div>

      {authHost ? (
        <InlineTokenForm
          host={authHost}
          onSaved={async (credential) => {
            await onCredentialSaved();
            setCredentialId(credential.id);
          }}
        />
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={pending || !parsed.success}>
          {pending ? "Fetching…" : "Fetch and add"}
        </Button>
      </div>
    </form>
  );
}

// A compact "add a token for this host" disclosure inside the add form.
function InlineTokenForm({
  host,
  onSaved,
}: {
  host: string;
  onSaved: (credential: RedactedCustomModCredential) => Promise<void>;
}) {
  const [open, setOpen] = React.useState(false);
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="justify-self-start text-xs text-primary underline-offset-4 hover:underline"
      >
        Add a token for {host}
      </button>
    );
  }
  return (
    <TokenForm
      fixedHost={host}
      onCancel={() => setOpen(false)}
      onSaved={async (credential) => {
        setOpen(false);
        await onSaved(credential);
      }}
    />
  );
}

// ---- Tokens ----

function TokenForm({
  fixedHost,
  onSaved,
  onCancel,
}: {
  fixedHost?: string;
  onSaved: (credential: RedactedCustomModCredential) => Promise<void> | void;
  onCancel?: () => void;
}) {
  const [label, setLabel] = React.useState("");
  // Default to the first kind with a fixed API host (GitHub today).
  const [host, setHost] = React.useState(
    fixedHost ??
      CUSTOM_MOD_SOURCE_KIND_LIST.find((k) => k.staticAuthHost)?.staticAuthHost ??
      "",
  );
  // A kind bound to this host explains what token to create; any other host
  // gets the generic copy.
  const tokenHint =
    CUSTOM_MOD_SOURCE_KIND_LIST.find((k) => k.staticAuthHost === host)?.tokenHint ??
    CUSTOM_MOD_SOURCE_KINDS.url.tokenHint;
  const [token, setToken] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Not a <form>: this can render inside the add form, and nested forms are
  // invalid HTML.
  async function save() {
    setPending(true);
    setError(null);
    const result = await saveCustomModCredential({ label, host, token });
    setPending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setToken("");
    await onSaved(result.value);
  }

  return (
    <div className="grid gap-3 rounded-block border border-border bg-card p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Label" htmlFor="custom-token-label">
          <Input
            id="custom-token-label"
            placeholder="GitHub (read-only, my-org)"
            maxLength={80}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </Field>
        <Field
          label="Host"
          htmlFor="custom-token-host"
          hint="The token is only ever sent to this host."
        >
          <Input
            id="custom-token-host"
            value={host}
            onChange={(e) => setHost(e.target.value)}
            disabled={fixedHost !== undefined}
            autoComplete="off"
          />
        </Field>
      </div>
      <Field
        label="Token"
        htmlFor="custom-token-value"
        hint={`${tokenHint} Stored on the server and never shown again.`}
      >
        <PasswordInput
          id="custom-token-value"
          autoComplete="off"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
      </Field>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        {onCancel ? (
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={pending || !label.trim() || !token.trim()}
          onClick={() => void save()}
        >
          {pending ? "Saving…" : "Save token"}
        </Button>
      </div>
    </div>
  );
}

function TokenList({
  credentials,
  onChanged,
}: {
  credentials: readonly RedactedCustomModCredential[];
  onChanged: () => Promise<void>;
}) {
  const [error, setError] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(credentials.length === 0);

  async function remove(id: string) {
    setError(null);
    const result = await deleteCustomModCredential(id);
    if (!result.ok) setError(result.error);
    await onChanged();
  }

  return (
    <div className="mt-3 grid gap-2 border-t border-border pt-3">
      {credentials.length > 0 ? (
        <ul className="grid gap-1.5">
          {credentials.map((c) => (
            <li
              key={c.id}
              className="flex items-center gap-2 rounded-block border border-border bg-card px-3 py-2 text-sm"
            >
              <KeyRound className="size-3.5 text-text-faint" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{c.label}</span>
              <span className="font-mono text-2xs text-text-faint">{c.host}</span>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Delete token ${c.label}`}
                onClick={() => void remove(c.id)}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {adding ? (
        <TokenForm
          onCancel={credentials.length > 0 ? () => setAdding(false) : undefined}
          onSaved={async () => {
            setAdding(false);
            await onChanged();
          }}
        />
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="justify-self-start"
          onClick={() => setAdding(true)}
        >
          <Plus /> Add token
        </Button>
      )}
    </div>
  );
}

// ---- Sources: updates + removal ----

function SourceList({
  sources,
  onChanged,
}: {
  sources: readonly CustomModSource[];
  onChanged: () => void;
}) {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [messages, setMessages] = React.useState<Record<string, { tone: "ok" | "error"; text: string }>>({});

  async function run(id: string, action: "refresh" | "remove") {
    setBusy(id);
    let message: { tone: "ok" | "error"; text: string };
    let changed = false;
    if (action === "remove") {
      const result = await removeCustomMod(id);
      changed = result.ok;
      message = result.ok
        ? { tone: "ok", text: "Removed." }
        : { tone: "error", text: result.error };
    } else {
      const result = await refreshCustomMod(id);
      changed = result.ok;
      if (!result.ok) message = { tone: "error", text: result.error };
      else if (result.value.newVersionId) {
        const latest = result.value.source.versions[0];
        message = {
          tone: "ok",
          text: `Fetched ${latest?.label ?? "a new version"}. Stage it from the list below.`,
        };
      } else message = { tone: "ok", text: "Already up to date." };
    }
    setBusy(null);
    setMessages((m) => ({ ...m, [id]: message }));
    if (changed) onChanged();
  }

  if (sources.length === 0) {
    return (
      <p className="mt-3 border-t border-border pt-3 text-xs text-text-muted">
        No custom mods yet.
      </p>
    );
  }
  return (
    <ul className="mt-3 grid gap-1.5 border-t border-border pt-3">
      {sources.map((source) => {
        const latest = source.versions[0];
        const message = messages[source.id];
        return (
          <li
            key={source.id}
            className="grid gap-1 rounded-block border border-border bg-card px-3 py-2"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                {source.name}
              </span>
              {source.credentialId ? (
                <Badge tone="muted" size="sm">
                  <KeyRound className="size-3" /> Private
                </Badge>
              ) : null}
              {latest ? (
                <span className="font-mono text-2xs text-text-faint">{latest.label}</span>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null}
                onClick={() => void run(source.id, "refresh")}
              >
                <RefreshCw className={cn(busy === source.id && "animate-spin")} />
                Check
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Remove ${source.name}`}
                disabled={busy !== null}
                onClick={() => void run(source.id, "remove")}
              >
                <Trash2 />
              </Button>
            </div>
            <p className="truncate font-mono text-2xs text-text-faint">
              {describeCustomModSpec(source.spec)}
            </p>
            {message ? (
              <p
                role={message.tone === "error" ? "alert" : "status"}
                className={cn(
                  "text-xs",
                  message.tone === "error" ? "text-destructive" : "text-text-muted",
                )}
              >
                {message.text}
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
