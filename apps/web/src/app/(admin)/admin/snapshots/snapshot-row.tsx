"use client";

import * as React from "react";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  CloudUpload,
  Globe,
  Layers,
  Loader2,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Scissors,
  Settings2,
  ShieldCheck,
  Trash2,
} from "lucide-react";

import type { VerbOutput } from "@beacon/shared/rpc";
import { pinSnapshot, deleteSnapshot } from "@/lib/actions/snapshot";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@thoughts-on-things/beacon-ui";

import { KindBadge, RenameDialog, RestoreDialog, TriggerBadge } from "./restore-dialog";
import { formatBytes, formatRelative, formatUtc } from "./format";

type SnapshotListing = VerbOutput<"snapshot.list">["snapshots"][number];

export function SnapshotRow({
  snapshot,
  enabledRemoteIds = [],
}: {
  snapshot: SnapshotListing;
  // Currently-enabled remote ids, so a not-yet-mirrored snapshot can show an
  // explicit "Offsite pending" chip (the offsite-copy clock catches up later).
  enabledRemoteIds?: string[];
}) {
  const { manifest, archiveBytes, archivePresent } = snapshot;
  const [pinPending, startPin] = React.useTransition();
  const [pinError, setPinError] = React.useState<string | null>(null);

  const displayName = manifest.name ?? manifest.id;
  const world = manifest.world;
  const okUploads = manifest.uploads.filter((u) => u.ok);
  const failedUploads = manifest.uploads.filter((u) => !u.ok);

  // Enabled remotes with no upload outcome yet (neither ok nor failed) for a
  // mirrorable (full restic) snapshot — i.e. the offsite copy hasn't run yet.
  const recordedRemoteIds = new Set(manifest.uploads.map((u) => u.remoteId));
  const offsitePendingCount =
    manifest.kind === "full" && world?.engine === "restic"
      ? enabledRemoteIds.filter((id) => !recordedRemoteIds.has(id)).length
      : 0;

  const handlePin = () => {
    setPinError(null);
    startPin(async () => {
      const res = await pinSnapshot({ id: manifest.id, pinned: !manifest.pinned });
      if (!res.ok) setPinError(res.error);
    });
  };

  return (
    <li className="group -mx-2 flex items-start gap-3 rounded-block px-2 py-4 transition-colors duration-(--duration-fast) first:pt-2 last:pb-2 hover:bg-muted/10">
      {/* Kind-differentiated icon: camera = full (world), layers = config */}
      <span
        className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-block border border-border-strong bg-muted/40 text-text-faint shadow-(--shadow-block-sm)"
        aria-hidden
      >
        {manifest.kind === "full" ? (
          <Camera className="size-4" />
        ) : (
          <Layers className="size-4" />
        )}
      </span>

      {/* Main content */}
      <div className="min-w-0 flex-1">
        {/* Name row */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-display text-foreground">
            {displayName}
          </span>
          {manifest.pinned ? (
            <Badge tone="warning" size="sm">
              Pinned
            </Badge>
          ) : null}
          <KindBadge kind={manifest.kind} />
          <TriggerBadge trigger={manifest.trigger} />
        </div>

        {/* Meta row: relative time (absolute on hover) + size + dedup delta */}
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-2xs text-text-faint">
          <span title={formatUtc(manifest.createdAt)}>
            {formatRelative(manifest.createdAt)}
          </span>
          {archivePresent && archiveBytes > 0 ? (
            <span>{formatBytes(archiveBytes)}</span>
          ) : manifest.kind === "config" ? (
            <span className="text-text-faint">Config only</span>
          ) : (
            <span className="text-warning">Archive missing</span>
          )}
          {world?.engine === "restic" && world.deltaBytes != null ? (
            <span
              className="text-success"
              title="New data added to the deduplicated repository by this snapshot"
            >
              +{formatBytes(world.deltaBytes)} new
            </span>
          ) : null}
        </div>

        {/* Facet pills */}
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {world !== null ? (
            <FacetPill icon={<Globe className="size-3" />}>
              World · {world.levelName}
            </FacetPill>
          ) : null}
          <FacetPill icon={<Settings2 className="size-3" />}>
            {manifest.server.loaderLabel}
            {manifest.server.mcVersion ? ` ${manifest.server.mcVersion}` : ""}
            {manifest.server.mods.length > 0
              ? ` · ${manifest.server.mods.length} ${
                  manifest.server.mods.length === 1 ? "mod" : "mods"
                }`
              : ""}
          </FacetPill>
          {world?.engine === "restic" ? (
            <FacetPill icon={<ShieldCheck className="size-3" />}>
              Deduplicated
            </FacetPill>
          ) : null}
          {world && world.excludes.length > 0 ? (
            <FacetPill
              icon={<Scissors className="size-3" />}
              title={`Skipped ${world.excludes.length} regenerable cache ${
                world.excludes.length === 1 ? "pattern" : "patterns"
              } (e.g. Distant Horizons LOD) — rebuilt from the world on demand`}
            >
              Lean
            </FacetPill>
          ) : null}
          {/* Offsite status: one chip per successful remote, plus failures */}
          {okUploads.map((u) => (
            <span
              key={u.remoteId}
              className="inline-flex items-center gap-1 rounded-full border border-success/40 bg-success/10 px-2 py-0.5 font-mono text-2xs text-success"
              title={`Copied offsite to ${u.label}`}
            >
              <CloudUpload className="size-3" aria-hidden />
              {u.label}
            </span>
          ))}
          {failedUploads.map((u) => (
            <span
              key={u.remoteId}
              className="inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 font-mono text-2xs text-warning"
              title={`Offsite copy to ${u.label} failed: ${u.message}`}
            >
              <AlertTriangle className="size-3" aria-hidden />
              {u.label}
            </span>
          ))}
          {offsitePendingCount > 0 ? (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/30 px-2 py-0.5 font-mono text-2xs text-text-faint"
              title="Not yet copied to every enabled remote — the offsite-copy clock will catch up"
            >
              <CloudUpload className="size-3" aria-hidden />
              Offsite pending
            </span>
          ) : null}
          {manifest.integrity ? (
            <span
              className={
                manifest.integrity.state === "ok"
                  ? "inline-flex items-center gap-1 rounded-full border border-success/40 bg-success/10 px-2 py-0.5 font-mono text-2xs text-success"
                  : "inline-flex items-center gap-1 rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 font-mono text-2xs text-destructive"
              }
              title={`Integrity ${manifest.integrity.state} · ${formatUtc(manifest.integrity.checkedAt)}`}
            >
              <CheckCircle2 className="size-3" aria-hidden />
              {manifest.integrity.state === "ok" ? "Verified" : "Check failed"}
            </span>
          ) : null}
        </div>

        {/* Note */}
        {manifest.note ? (
          <p className="mt-1 text-xs text-text-faint">{manifest.note}</p>
        ) : null}
        {pinError ? (
          <p className="mt-1 text-xs text-destructive">{pinError}</p>
        ) : null}
      </div>

      {/* Actions */}
      <div className="flex shrink-0 items-center gap-1">
        <RestoreDialog manifest={manifest}>
          <Button variant="secondary" size="sm" title="Restore this snapshot">
            <RotateCcw />
            Restore
          </Button>
        </RestoreDialog>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="More actions">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <RenameDialog manifest={manifest}>
              <DropdownMenuItem onSelect={(e) => e.preventDefault()}>
                <Pencil className="size-4" />
                Rename
              </DropdownMenuItem>
            </RenameDialog>
            <DropdownMenuItem onSelect={handlePin} disabled={pinPending}>
              {pinPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : manifest.pinned ? (
                <PinOff className="size-4" />
              ) : (
                <Pin className="size-4" />
              )}
              {manifest.pinned ? "Unpin" : "Pin"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DeleteSnapshotDialog
              id={manifest.id}
              name={displayName}
              pinned={manifest.pinned}
            >
              <DropdownMenuItem
                onSelect={(e) => e.preventDefault()}
                className="text-destructive focus:text-destructive"
              >
                <Trash2 className="size-4" />
                Delete
              </DropdownMenuItem>
            </DeleteSnapshotDialog>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

function FacetPill({
  icon,
  children,
  title,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  title?: string;
}) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/30 px-2 py-0.5 font-mono text-2xs text-text-secondary"
      title={title}
    >
      <span aria-hidden>{icon}</span>
      {children}
    </span>
  );
}

// Styled delete confirmation, replacing the old native window.confirm. Pinned
// snapshots explain why they're protected instead of silently alerting.
function DeleteSnapshotDialog({
  id,
  name,
  pinned,
  children,
}: {
  id: string;
  name: string;
  pinned: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);

  const confirm = () => {
    setError(null);
    startTransition(async () => {
      const res = await deleteSnapshot({ id });
      if (res.ok) setOpen(false);
      else setError(res.error);
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setError(null);
      }}
    >
      {/* The dropdown item is the trigger; asChild keeps Radix's portal so the
          dialog survives the menu closing (mirrors RenameDialog). */}
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="inline-flex items-center gap-2">
            <Trash2 className="size-4 text-destructive" /> Delete snapshot
          </DialogTitle>
          <DialogDescription>
            {pinned ? (
              <>
                <span className="font-medium text-foreground">{name}</span> is
                pinned. Unpin it first — pinned snapshots are protected from
                deletion and retention pruning.
              </>
            ) : (
              <>
                Permanently delete{" "}
                <span className="font-medium text-foreground">{name}</span>? This
                removes its world data and config manifest and cannot be undone.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={pending}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={confirm}
            disabled={pending || pinned}
          >
            {pending ? <Loader2 className="animate-spin" /> : <Trash2 />}
            Delete snapshot
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
