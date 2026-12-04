"use client";

import * as React from "react";
import {
  AlertTriangle,
  Cloud,
  Database,
  HardDrive,
  Loader2,
  RotateCcw,
  Search,
} from "lucide-react";

import type { RedactedRemote } from "@beacon/shared/backup-remotes-service";
import type { SnapshotManifest } from "@beacon/shared/snapshot-manifest";
import {
  browseRemoteSnapshots,
  browseSavedSnapshots,
  restoreFromRemote,
  restoreFromSaved,
  type RemoteConnection,
} from "@/lib/actions/snapshot-recover";
import { Badge } from "@thoughts-on-things/beacon-ui";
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
import { cn } from "@thoughts-on-things/beacon-ui";
import { formatBytes, formatRelative } from "./format";

// Duplicated from the shared service to keep the server module out of the
// browser bundle (same pattern as remote-storage-card).
const PROVIDERS = ["Cloudflare", "Backblaze", "Wasabi", "AWS", "Other"] as const;

const EMPTY: RemoteConnection = {
  provider: "Cloudflare",
  bucket: "",
  endpoint: "",
  region: "",
  prefix: "",
  accessKeyId: "",
  secretAccessKey: "",
};

type Source = "saved" | "manual";

// Disaster recovery: browse the snapshots stored in an offsite bucket and
// restore world + config onto this host — the return trip for offsite backups.
//
// Two ways in: pick a bucket you've already configured (no re-entering keys or
// the repository password — this host already holds them), or connect a bucket
// by hand for true disaster recovery onto a fresh host.
export function RecoverFromRemoteDialog({
  remotes,
  children,
}: {
  remotes: RedactedRemote[];
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);

  // Default to the saved-remote path when there's anything to pick.
  const [source, setSource] = React.useState<Source>(
    remotes.length > 0 ? "saved" : "manual",
  );
  const [savedRemoteId, setSavedRemoteId] = React.useState(
    remotes[0]?.id ?? "",
  );
  const [conn, setConn] = React.useState<RemoteConnection>(EMPTY);

  const [browsing, startBrowse] = React.useTransition();
  const [snapshots, setSnapshots] = React.useState<SnapshotManifest[] | null>(null);
  const [browseError, setBrowseError] = React.useState<string | null>(null);

  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [repoPassword, setRepoPassword] = React.useState("");
  const [restoreWorld, setRestoreWorld] = React.useState(true);
  const [restoreConfig, setRestoreConfig] = React.useState(true);
  const [restoring, startRestore] = React.useTransition();
  const [restoreError, setRestoreError] = React.useState<string | null>(null);

  const set = (patch: Partial<RemoteConnection>) =>
    setConn((c) => ({ ...c, ...patch }));

  const reset = () => {
    setSource(remotes.length > 0 ? "saved" : "manual");
    setSavedRemoteId(remotes[0]?.id ?? "");
    setConn(EMPTY);
    setSnapshots(null);
    setBrowseError(null);
    setSelectedId(null);
    setRepoPassword("");
    setRestoreWorld(true);
    setRestoreConfig(true);
    setRestoreError(null);
  };

  // Switching source / remote invalidates whatever was browsed.
  const clearBrowse = () => {
    setSnapshots(null);
    setBrowseError(null);
    setSelectedId(null);
    setRestoreError(null);
  };

  const canBrowse =
    source === "saved"
      ? Boolean(savedRemoteId)
      : Boolean(conn.bucket.trim() && conn.accessKeyId.trim() && conn.secretAccessKey);

  const browse = () => {
    setBrowseError(null);
    setSnapshots(null);
    setSelectedId(null);
    startBrowse(async () => {
      const res =
        source === "saved"
          ? await browseSavedSnapshots(savedRemoteId)
          : await browseRemoteSnapshots(conn);
      if (res.ok) setSnapshots(res.snapshots);
      else setBrowseError(res.error);
    });
  };

  const selected = snapshots?.find((s) => s.id === selectedId) ?? null;
  const scopeError = !restoreWorld && !restoreConfig;

  const restore = () => {
    if (!selected || scopeError) return;
    setRestoreError(null);
    startRestore(async () => {
      const res =
        source === "saved"
          ? await restoreFromSaved({
              remoteId: savedRemoteId,
              snapshotId: selected.id,
              restoreWorld,
              restoreConfig,
              safetySnapshot: true,
              reconcileLoadout: true,
            })
          : await restoreFromRemote({
              connection: conn,
              repoPassword,
              // Encryption is implied by whether a password was entered — an
              // unencrypted repo has none. Defaulting this to false (rather than
              // true) is what keeps a blank password from poisoning the engine
              // config with an encrypted-but-passwordless state.
              encrypted: repoPassword.length > 0,
              snapshotId: selected.id,
              restoreWorld,
              restoreConfig,
              safetySnapshot: true,
              reconcileLoadout: true,
            });
      // Success redirects; only an error returns.
      if (!res.ok) setRestoreError(res.error);
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="inline-flex items-center gap-2">
            <Cloud className="size-4 text-primary" /> Restore from a remote
          </DialogTitle>
          <DialogDescription>
            Pull a snapshot back from offsite storage onto this server. Pick a
            bucket, browse what&apos;s stored there, then restore.
          </DialogDescription>
        </DialogHeader>

        {/* Step 1 — choose a source */}
        <div className="space-y-3">
          {remotes.length > 0 ? (
            <div className="inline-flex rounded-block border border-border-strong bg-muted/30 p-0.5 text-sm">
              <SourceTab
                active={source === "saved"}
                onClick={() => {
                  setSource("saved");
                  clearBrowse();
                }}
              >
                Configured remote
              </SourceTab>
              <SourceTab
                active={source === "manual"}
                onClick={() => {
                  setSource("manual");
                  clearBrowse();
                }}
              >
                Connect a bucket
              </SourceTab>
            </div>
          ) : null}

          {source === "saved" ? (
            <Field
              label="Remote"
              htmlFor="rc-saved"
              hint="One of your configured offsite destinations. Its keys and the repository password are already on this server."
            >
              <NativeSelect
                id="rc-saved"
                value={savedRemoteId}
                onChange={(e) => {
                  setSavedRemoteId(e.target.value);
                  clearBrowse();
                }}
              >
                {remotes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label} · {[r.bucket, r.prefix].filter(Boolean).join("/")}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          ) : (
            <ManualConnectionFields conn={conn} set={set} />
          )}

          <Button
            variant="secondary"
            size="sm"
            onClick={browse}
            disabled={!canBrowse || browsing}
          >
            {browsing ? <Loader2 className="animate-(--animate-block-spin)" /> : <Search />}
            Browse snapshots
          </Button>
          {browseError ? (
            <p className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive">
              {browseError}
            </p>
          ) : null}
        </div>

        {/* Step 2 — discovered snapshots */}
        {snapshots ? (
          <div className="animate-fade-in space-y-2 border-t border-border/60 pt-3">
            {snapshots.length === 0 ? (
              <div className="flex items-start gap-2.5 rounded-block border border-border/60 bg-muted/20 px-3 py-2.5 text-sm text-text-muted">
                <HardDrive className="mt-0.5 size-4 shrink-0 text-text-faint" aria-hidden />
                <span>
                  No snapshots found here. Check the bucket and key prefix —
                  offsite copies are stored under the prefix you set on the
                  remote.
                </span>
              </div>
            ) : (
              <>
                <p className="font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
                  {snapshots.length} found · pick one to restore
                </p>
                <ul className="max-h-56 space-y-1.5 overflow-y-auto">
                  {snapshots.map((s) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedId(s.id)}
                        className={cn(
                          "flex w-full items-start gap-3 rounded-block border px-3 py-2 text-left transition-colors duration-(--duration-fast)",
                          selectedId === s.id
                            ? "border-primary bg-primary/10"
                            : "border-border/60 bg-muted/20 hover:bg-muted/40",
                        )}
                      >
                        <Database className="mt-0.5 size-4 shrink-0 text-text-faint" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="truncate font-display text-foreground">
                              {s.name ?? s.id}
                            </span>
                            <Badge tone={s.kind === "full" ? "primary" : "muted"} size="sm">
                              {s.kind === "full" ? "Full" : "Config"}
                            </Badge>
                          </span>
                          <span className="mt-0.5 block font-mono text-2xs text-text-faint">
                            {formatRelative(s.createdAt)}
                            {s.world ? ` · ${formatBytes(s.world.sizeBytes)}` : ""}
                            {` · ${s.server.loaderLabel}`}
                            {s.server.mcVersion ? ` ${s.server.mcVersion}` : ""}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        ) : null}

        {/* Step 3 — restore options for the selected snapshot */}
        {selected ? (
          <div className="animate-slide-up space-y-3 border-t border-border/60 pt-3">
            {source === "manual" ? (
              <Field
                label="Repository password"
                htmlFor="rc-password"
                hint="The password shown when you set up encryption. Leave blank for an unencrypted repository."
              >
                <Input
                  id="rc-password"
                  type="password"
                  value={repoPassword}
                  onChange={(e) => setRepoPassword(e.target.value)}
                  placeholder="restic repository password"
                  autoComplete="off"
                />
              </Field>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <ScopeToggle
                label="World data"
                checked={restoreWorld}
                disabled={!selected.world}
                onChange={setRestoreWorld}
                hint={selected.world ? "Roll the map back" : "Not in this snapshot"}
              />
              <ScopeToggle
                label="Server config"
                checked={restoreConfig}
                onChange={setRestoreConfig}
                hint="Loader, version, mods"
              />
            </div>
            {scopeError ? (
              <p className="text-xs text-destructive">Select at least one scope.</p>
            ) : null}
            <div className="flex items-start gap-2 rounded-block border border-warning/45 bg-warning/10 px-3 py-2 text-xs text-warning">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              This replaces the current world/config and restarts the server. A
              safety snapshot of the current state is taken first.
            </div>
            {restoreError ? (
              <p className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive">
                {restoreError}
              </p>
            ) : null}
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={restoring}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={restore}
            disabled={!selected || scopeError || restoring}
          >
            {restoring ? <Loader2 className="animate-(--animate-block-spin)" /> : <RotateCcw />}
            Restore to this server
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SourceTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-[calc(var(--radius-block)-2px)] px-3 py-1.5 font-display transition-colors duration-(--duration-fast)",
        active
          ? "bg-card text-foreground shadow-(--shadow-block-sm)"
          : "text-text-faint hover:text-text-secondary",
      )}
    >
      {children}
    </button>
  );
}

function ManualConnectionFields({
  conn,
  set,
}: {
  conn: RemoteConnection;
  set: (patch: Partial<RemoteConnection>) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Provider" htmlFor="rc-provider">
        <NativeSelect
          id="rc-provider"
          value={conn.provider}
          onChange={(e) =>
            set({ provider: e.target.value as RemoteConnection["provider"] })
          }
        >
          {PROVIDERS.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="Bucket" htmlFor="rc-bucket">
        <Input
          id="rc-bucket"
          value={conn.bucket}
          onChange={(e) => set({ bucket: e.target.value })}
          placeholder="minecraft-backups"
          autoComplete="off"
        />
      </Field>
      <Field
        label="Endpoint"
        htmlFor="rc-endpoint"
        hint="Blank for AWS. Required for R2, B2, Wasabi."
      >
        <Input
          id="rc-endpoint"
          value={conn.endpoint}
          onChange={(e) => set({ endpoint: e.target.value })}
          placeholder="https://<account>.r2.cloudflarestorage.com"
          autoComplete="off"
        />
      </Field>
      <Field label="Key prefix" htmlFor="rc-prefix" hint="Folder inside the bucket.">
        <Input
          id="rc-prefix"
          value={conn.prefix}
          onChange={(e) => set({ prefix: e.target.value })}
          placeholder="server/backups"
          autoComplete="off"
        />
      </Field>
      <Field label="Access key ID" htmlFor="rc-akid">
        <Input
          id="rc-akid"
          value={conn.accessKeyId}
          onChange={(e) => set({ accessKeyId: e.target.value })}
          autoComplete="off"
        />
      </Field>
      <Field label="Secret access key" htmlFor="rc-secret">
        <Input
          id="rc-secret"
          type="password"
          value={conn.secretAccessKey}
          onChange={(e) => set({ secretAccessKey: e.target.value })}
          autoComplete="off"
        />
      </Field>
    </div>
  );
}

function ScopeToggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div
      className="flex items-center justify-between gap-2 rounded-block border border-border/60 bg-muted/20 px-3 py-2.5"
      data-disabled={disabled ? "" : undefined}
    >
      <div className="min-w-0">
        <p className="text-sm font-medium text-text-secondary">{label}</p>
        <p className="truncate text-xs text-text-faint">{hint}</p>
      </div>
      <Switch
        checked={checked && !disabled}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-label={label}
      />
    </div>
  );
}
