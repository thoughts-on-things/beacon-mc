"use client";

import * as React from "react";
import { AlertTriangle, Loader2, RotateCcw, Shield } from "lucide-react";

import type { SnapshotManifest } from "@beacon/shared/snapshot-manifest";
import {
  renameSnapshot,
  restoreSnapshot,
  type RestoreSnapshotActionResult,
} from "@/lib/actions/snapshot";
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
import { formatBytes } from "./format";

interface RestoreDialogProps {
  manifest: SnapshotManifest;
  children: React.ReactNode;
}

// Restore scope picker: 3-state checkbox logic, controlled by whether
// the facet was actually captured in this snapshot. Legacy bare-tarball
// snapshots have server=null, so restoreConfig is forced off and
// disabled. Config-only snapshots have world=null so restoreWorld is
// forced off and disabled.
export function RestoreDialog({ manifest, children }: RestoreDialogProps) {
  const [open, setOpen] = React.useState(false);
  const [result, setResult] = React.useState<RestoreSnapshotActionResult | null>(null);
  const [pending, startRestore] = React.useTransition();

  const canRestoreWorld = manifest.world !== null;

  const [restoreWorld, setRestoreWorld] = React.useState(canRestoreWorld);
  const [restoreConfig, setRestoreConfig] = React.useState(true);
  const [safetySnapshot, setSafetySnapshot] = React.useState(true);
  const [reconcileLoadout, setReconcileLoadout] = React.useState(true);
  const [delaySeconds, setDelaySeconds] = React.useState("0");
  const [customDelaySeconds, setCustomDelaySeconds] = React.useState("120");
  const [warningMessage, setWarningMessage] = React.useState("");
  const [reason, setReason] = React.useState("");

  const scopeError = !restoreWorld && !restoreConfig
    ? "Select at least one scope to restore."
    : null;

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setResult(null);
      setRestoreWorld(canRestoreWorld);
      setRestoreConfig(true);
      setSafetySnapshot(true);
      setReconcileLoadout(true);
      setDelaySeconds("0");
      setCustomDelaySeconds("120");
      setWarningMessage("");
      setReason("");
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (scopeError) return;
    startRestore(async () => {
      const res = await restoreSnapshot({
        snapshotId: manifest.id,
        restoreWorld,
        restoreConfig,
        safetySnapshot,
        reconcileLoadout,
        ...(Number(delaySeconds === "custom" ? customDelaySeconds : delaySeconds) > 0
          ? { delaySeconds: Number(delaySeconds === "custom" ? customDelaySeconds : delaySeconds) }
          : {}),
        ...(warningMessage.trim() ? { warningMessage: warningMessage.trim() } : {}),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      setResult(res);
    });
  };

  const displayName = manifest.name ?? manifest.id;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="inline-flex items-center gap-2">
            <AlertTriangle className="size-5 text-warning" />
            Restore snapshot
          </DialogTitle>
          <DialogDescription>
            Restore <strong className="text-foreground">{displayName}</strong>{" "}
            to the server. This will restart the Minecraft container. Choose
            what to restore below.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Scope picker */}
          <div className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-[0.14em] text-text-faint">
              Restore scope
            </p>
            <div
              className="flex items-center justify-between gap-3 rounded-block border border-border-strong bg-muted/30 px-3 py-2.5"
              data-disabled={!canRestoreWorld || undefined}
            >
              <div>
                <p className={`text-sm font-medium ${canRestoreWorld ? "text-text-secondary" : "text-text-faint"}`}>
                  World data
                </p>
                <p className="text-xs text-text-faint">
                  {canRestoreWorld
                    ? `Level "${manifest.world!.levelName}": ${formatBytes(manifest.world!.sizeBytes)}`
                    : "Not captured in this snapshot"}
                </p>
              </div>
              <Switch
                checked={restoreWorld}
                onCheckedChange={setRestoreWorld}
                disabled={!canRestoreWorld}
                aria-label="Restore world data"
              />
            </div>
            <div className="flex items-center justify-between gap-3 rounded-block border border-border-strong bg-muted/30 px-3 py-2.5">
              <div>
                <p className="text-sm font-medium text-text-secondary">
                  Server config
                </p>
                <p className="text-xs text-text-faint">
                  {`${manifest.server.loaderLabel} · ${manifest.server.mcVersion ?? "unknown version"} · ${manifest.server.mods.length} ${manifest.server.mods.length === 1 ? "mod" : "mods"}`}
                </p>
              </div>
              <Switch
                checked={restoreConfig}
                onCheckedChange={setRestoreConfig}
                aria-label="Restore server config"
              />
            </div>
            {scopeError ? (
              <p className="text-xs text-destructive">{scopeError}</p>
            ) : null}
          </div>

          {/* Safety snapshot */}
          <div className="flex items-center justify-between gap-3 rounded-block border border-border/60 bg-muted/20 px-3 py-2.5">
            <div className="flex items-start gap-2">
              <Shield className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
              <div>
                <p className="text-sm font-medium text-text-secondary">
                  Safety snapshot before restore
                </p>
                <p className="text-xs text-text-faint">
                  Captures the current server state first, so you can reverse
                  this restore if needed.
                </p>
              </div>
            </div>
            <Switch
              checked={safetySnapshot}
              onCheckedChange={setSafetySnapshot}
              aria-label="Take safety snapshot before restore"
            />
          </div>

          {/* Loadout reconciliation — only relevant when restoring config */}
          {restoreConfig ? (
            <div className="flex items-center justify-between gap-3 rounded-block border border-border/60 bg-muted/20 px-3 py-2.5">
              <div>
                <p className="text-sm font-medium text-text-secondary">
                  Update the active loadout to match
                </p>
                <p className="text-xs text-text-faint">
                  Keeps your live configuration in sync with this restore so it
                  doesn&apos;t show as drifted afterward.
                </p>
              </div>
              <Switch
                checked={reconcileLoadout}
                onCheckedChange={setReconcileLoadout}
                aria-label="Update the active loadout to match the restore"
              />
            </div>
          ) : null}

          {/* Delay / warning */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[10rem_1fr]">
            <Field
              label="Notify in-game"
              htmlFor="restore-delay"
              hint="Delay before the restore runs."
            >
              <NativeSelect
                id="restore-delay"
                value={delaySeconds}
                onChange={(e) => setDelaySeconds(e.target.value)}
              >
                <option value="0">Now (no warning)</option>
                <option value="30">In 30 seconds</option>
                <option value="60">In 1 minute</option>
                <option value="300">In 5 minutes</option>
                <option value="900">In 15 minutes</option>
                <option value="custom">Custom seconds</option>
              </NativeSelect>
            </Field>
            <Field
              label="Warning message"
              htmlFor="restore-warning"
              hint={
                delaySeconds === "0"
                  ? "Used only when a delay is set."
                  : "Broadcast to every online player via tellraw."
              }
            >
              <Input
                id="restore-warning"
                value={warningMessage}
                onChange={(e) => setWarningMessage(e.target.value)}
                maxLength={200}
                placeholder="Server is rolling back: find a safe spot."
                disabled={delaySeconds === "0"}
              />
            </Field>
            {delaySeconds === "custom" ? (
              <Field
                label="Custom delay"
                htmlFor="restore-custom-delay"
                hint="1 to 1800 seconds."
                className="sm:col-span-2"
              >
                <Input
                  id="restore-custom-delay"
                  type="number"
                  min={1}
                  max={1800}
                  inputMode="numeric"
                  value={customDelaySeconds}
                  onChange={(e) => setCustomDelaySeconds(e.target.value)}
                />
              </Field>
            ) : null}
          </div>

          <Field
            label="Reason (optional)"
            htmlFor="restore-reason"
            hint="Stored in the audit log so the team knows why."
          >
            <Input
              id="restore-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={200}
              placeholder="e.g. rolling back after a bad mod update"
            />
          </Field>

          {result && !result.ok ? (
            <p
              role="alert"
              className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
            >
              {result.error}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setOpen(false)}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={pending || Boolean(scopeError)}
            >
              {pending ? (
                <Loader2 className="animate-(--animate-block-spin)" />
              ) : (
                <RotateCcw />
              )}
              {pending ? "Starting restore…" : "Restore snapshot"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Rename dialog: inline editing of name and note.
interface RenameDialogProps {
  manifest: SnapshotManifest;
  children: React.ReactNode;
}

export function RenameDialog({ manifest, children }: RenameDialogProps) {
  const [open, setOpen] = React.useState(false);
  const [pending, startSave] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setError(null);
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const name = String(fd.get("name") ?? "").trim() || null;
    const note = String(fd.get("note") ?? "").trim() || null;
    startSave(async () => {
      const res = await renameSnapshot({ id: manifest.id, name, note });
      if (res.ok) {
        setOpen(false);
      } else {
        setError(res.error);
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename snapshot</DialogTitle>
          <DialogDescription>
            Update the display name or note for this snapshot. Leave a field
            blank to clear it.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <Field label="Name" htmlFor="rename-name" optional>
            <Input
              id="rename-name"
              name="name"
              maxLength={120}
              defaultValue={manifest.name ?? ""}
              placeholder={manifest.id}
              autoFocus
            />
          </Field>
          <Field label="Note" htmlFor="rename-note" optional>
            <Input
              id="rename-note"
              name="note"
              maxLength={2000}
              defaultValue={manifest.note ?? ""}
              placeholder="Optional description…"
            />
          </Field>
          {error ? (
            <p
              role="alert"
              className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
            >
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? <Loader2 className="animate-(--animate-block-spin)" /> : null}
              {pending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Badge helpers used by SnapshotRow: co-located with the dialog logic
// since they share the same Beacon aesthetic layer.
export function KindBadge({ kind }: { kind: "full" | "config" }) {
  return (
    <Badge tone={kind === "full" ? "primary" : "muted"} size="sm">
      {kind === "full" ? "Full" : "Config"}
    </Badge>
  );
}

// Friendly labels for every snapshot trigger. `Partial` + fallback so adding a
// trigger to the manifest never breaks this build — it just shows the raw key
// until a label is added.
const TRIGGER_LABELS: Partial<Record<SnapshotManifest["trigger"], string>> = {
  manual: "Manual",
  scheduled: "Scheduled",
  "pre-restore": "Pre-restore",
  "pre-loader-switch": "Pre-loader",
  "pre-version-change": "Pre-version",
  "pre-mods-apply": "Pre-mods",
  "pre-worlds-activate": "Pre-world",
  "pre-loadout-activate": "Pre-loadout",
  "pre-upgrade": "Pre-upgrade",
};

export function TriggerBadge({
  trigger,
}: {
  trigger: SnapshotManifest["trigger"];
}) {
  const label = TRIGGER_LABELS[trigger] ?? trigger;
  const tone: "muted" | "warning" =
    trigger === "manual" || trigger === "scheduled" ? "muted" : "warning";
  return (
    <Badge tone={tone} size="sm">
      {label}
    </Badge>
  );
}
