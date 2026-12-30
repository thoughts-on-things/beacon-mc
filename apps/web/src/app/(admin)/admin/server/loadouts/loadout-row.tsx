"use client";

import * as React from "react";
import Link from "next/link";
import { useFormStatus } from "react-dom";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDot,
  Copy,
  Globe2,
  Layers,
  Loader2,
  MoreHorizontal,
  Package,
  PackageCheck,
  Pencil,
  Play,
  Replace,
  Save,
  ShieldAlert,
  Slash,
  Sliders,
  Trash2,
  Triangle,
} from "lucide-react";

import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@thoughts-on-things/beacon-ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

import {
  activateLoadout,
  applyActiveLoadout,
  copyLoadout,
  deleteLoadout,
  updateLoadoutFromCurrent,
  type LoadoutActionResult,
  type LoadoutActivateResult,
} from "@/lib/actions/loadouts";

import {
  computeLoadoutDrift,
  modSummary,
  type LoadoutDrift,
  type LoadoutSummary,
  type LoadoutsListResult,
} from "./types";
import { worldStorageFamily } from "@beacon/shared/server-loader";

import {
  loaderChangeConsequences,
  resolveLoaderChange,
  type LoaderChange,
} from "./loader-change";

export function LoadoutRow({
  loadout,
  current,
  isActive,
  readOnly,
  outOfBandKeys = [],
  runningLoaderId,
}: {
  loadout: LoadoutSummary;
  current: LoadoutsListResult["current"];
  isActive: boolean;
  readOnly: boolean;
  /** Env keys where the live container disagrees with the last-applied
   *  state (out-of-band change) — see computeOutOfBandEnvDrift. */
  outOfBandKeys?: string[];
  /** The loader the server runs now, so the "Switch to" dialog can warn when
   *  this loadout changes the loader kind. */
  runningLoaderId: string;
}) {
  const drift = isActive ? computeLoadoutDrift(loadout, current) : null;
  const outOfBand = isActive && outOfBandKeys.length > 0;
  const mods = modSummary(loadout);
  const envCount = Object.keys(loadout.env).length;

  return (
    <li
      className={cn(
        "relative flex flex-col gap-3 rounded-block border bg-card p-4 shadow-(--shadow-block-md) transition-colors",
        isActive
          ? "border-primary/60 ring-1 ring-primary/40"
          : "border-border-strong",
      )}
    >
      {isActive ? (
        <span
          aria-hidden
          className="absolute left-0 top-1/2 h-12 w-1 -translate-y-1/2 rounded-r-block bg-primary shadow-(--shadow-block-glow)"
        />
      ) : null}

      <div className="flex flex-wrap items-start gap-3">
        <Link
          href={`/admin/server/loadouts/${loadout.id}`}
          aria-label={`${readOnly ? "View" : "Customize"} ${loadout.name}`}
          className="grid size-10 shrink-0 place-items-center rounded-block border border-border-strong bg-muted/40 text-text-faint shadow-(--shadow-block-sm) transition-colors hover:border-primary hover:text-primary"
        >
          <Layers className="size-5" />
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/admin/server/loadouts/${loadout.id}`}
              className="truncate font-display text-lg text-foreground decoration-primary/60 underline-offset-4 hover:underline"
            >
              {loadout.name}
            </Link>
            {isActive ? (
              <Badge tone="success" size="sm" className="inline-flex items-center gap-1">
                <CircleDot className="size-3" aria-hidden /> Active
              </Badge>
            ) : null}
            {drift && !drift.inSync ? (
              <Badge tone="warning" size="sm" className="inline-flex items-center gap-1">
                <Triangle className="size-3 fill-current" aria-hidden /> Drifted
              </Badge>
            ) : null}
            {outOfBand ? (
              <Badge tone="warning" size="sm" className="inline-flex items-center gap-1">
                <ShieldAlert className="size-3" aria-hidden /> Server changed externally
              </Badge>
            ) : null}
            {drift && drift.inSync && !outOfBand ? (
              <Badge tone="muted" size="sm" className="inline-flex items-center gap-1">
                <CheckCircle2 className="size-3" aria-hidden /> In sync
              </Badge>
            ) : null}
          </div>
          {loadout.description ? (
            <p className="mt-1 max-w-2xl text-sm text-text-secondary">
              {loadout.description}
            </p>
          ) : null}

          <dl className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-text-secondary">
            <div className="inline-flex items-center gap-1.5">
              <Globe2 className="size-3.5 text-text-faint" aria-hidden />
              <dt className="sr-only">World</dt>
              <dd className="font-mono">{loadout.worldName}</dd>
            </div>
            <div className="inline-flex items-center gap-1.5">
              <PackageCheck className="size-3.5 text-text-faint" aria-hidden />
              <dt className="sr-only">Mods</dt>
              <dd>
                {mods.count} mod{mods.count === 1 ? "" : "s"}
                {mods.unpinned > 0 ? (
                  <span className="ml-1 text-warning">
                    · {mods.unpinned} unpinned
                  </span>
                ) : null}
              </dd>
            </div>
            <div className="inline-flex items-center gap-1.5">
              <Sliders className="size-3.5 text-text-faint" aria-hidden />
              <dt className="sr-only">Env overrides</dt>
              <dd>
                {envCount} env override{envCount === 1 ? "" : "s"}
              </dd>
            </div>
            {loadout.clientMods.length > 0 ? (
              <div className="inline-flex items-center gap-1.5">
                <Package className="size-3.5 text-text-faint" aria-hidden />
                <dt className="sr-only">Client mods</dt>
                <dd>
                  {loadout.clientMods.length} client mod
                  {loadout.clientMods.length === 1 ? "" : "s"}
                  {loadout.shared ? (
                    <span className="ml-1 text-text-faint">· shared link</span>
                  ) : null}
                </dd>
              </div>
            ) : null}
          </dl>

          {drift && !drift.inSync ? (
            <DriftBreakdown drift={drift} />
          ) : null}
        </div>

        {!readOnly ? (
          <div className="flex shrink-0 items-center gap-2">
            {isActive && ((drift && !drift.inSync) || outOfBand) ? (
              <>
                {/* Drift = plan/apply. Apply pushes the loadout live; "Save
                    changes here" pulls live back into the loadout (e.g. after a
                    snapshot restore that bypassed it). Also offered when the
                    container was changed out of band — Apply reconciles it. */}
                <ApplyLoadoutButton name={loadout.name} />
                <UpdateFromCurrentButton id={loadout.id} />
              </>
            ) : null}
            {isActive ? (
              <Badge tone="primary" size="sm" className="inline-flex items-center gap-1">
                Running
              </Badge>
            ) : (
              <ActivateLoadoutButton
                id={loadout.id}
                name={loadout.name}
                loaderChange={resolveLoaderChange(runningLoaderId, loadout.env)}
              />
            )}
            <RowMoreMenu loadout={loadout} />
          </div>
        ) : null}
      </div>
    </li>
  );
}

export function DriftBreakdown({
  drift,
}: {
  drift: LoadoutDrift;
}) {
  return (
    <div className="mt-3 rounded-block border border-warning/40 bg-warning/8 p-3">
      <div className="inline-flex items-center gap-2 font-pixel text-2xs uppercase tracking-[0.16em] text-warning">
        <AlertTriangle className="size-3.5" aria-hidden /> Modified since activation
      </div>
      <ul className="mt-2 space-y-1 text-xs text-text-secondary">
        {drift.worldChanged ? (
          <li>The active world differs from this loadout&apos;s world.</li>
        ) : null}
        {drift.modsChanged ? (
          <li>The running mod set differs from this loadout&apos;s pins.</li>
        ) : null}
        {drift.envChangedKeys.length > 0 ? (
          <li>
            Env keys changed:{" "}
            <code className="font-mono text-2xs text-foreground">
              {drift.envChangedKeys.join(", ")}
            </code>
          </li>
        ) : null}
        {drift.modConfigChanged ? (
          <li>Per-mod config differs from what&apos;s applied.</li>
        ) : null}
      </ul>
    </div>
  );
}

export function UpdateFromCurrentButton({ id }: { id: string }) {
  const [result, action] = React.useActionState<LoadoutActionResult | null, FormData>(
    updateLoadoutFromCurrent,
    null,
  );
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <UpdateFromCurrentSubmit />
      {result?.ok === false ? (
        <p className="mt-1 max-w-xs text-2xs text-destructive">{result.error}</p>
      ) : null}
    </form>
  );
}

function UpdateFromCurrentSubmit() {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      variant="outline"
      size="sm"
      disabled={pending}
      title="Capture the live server's current state into this loadout (no recreate) — e.g. after a snapshot restore"
    >
      {pending ? (
        <Loader2 className="size-4 animate-(--animate-block-spin)" />
      ) : (
        <Save className="size-4" />
      )}
      {pending ? "Importing..." : "Import live changes"}
    </Button>
  );
}

function ActivateLoadoutButton({
  id,
  name,
  loaderChange,
}: {
  id: string;
  name: string;
  /** Non-null when activating this loadout changes the server loader. */
  loaderChange: LoaderChange | null;
}) {
  const [open, setOpen] = React.useState(false);
  const [delaySeconds, setDelaySeconds] = React.useState("30");
  const [warningMessage, setWarningMessage] = React.useState(
    "The server is swapping configuration. Please prepare to reconnect.",
  );
  const [result, action] = React.useActionState<LoadoutActivateResult | null, FormData>(
    activateLoadout,
    null,
  );

  return (
    <>
      <Button
        type="button"
        variant="primary"
        size="sm"
        onClick={() => setOpen(true)}
      >
        <Play className="size-4" />
        Switch to
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form action={action}>
            <input type="hidden" name="id" value={id} />
            <input
              type="hidden"
              name="delaySeconds"
              value={delaySeconds === "custom" ? "120" : delaySeconds}
            />
            <DialogHeader>
              <DialogTitle>Switch the server to {name}?</DialogTitle>
              <DialogDescription>
                The server snapshots its current world, recreates the
                container with this loadout&apos;s env + mods + world, then
                verifies the server answers before reporting success.
              </DialogDescription>
            </DialogHeader>
            {loaderChange ? (
              <LoaderChangeNotice change={loaderChange} />
            ) : null}
            <div className="mt-4 grid gap-3 sm:grid-cols-[10rem_1fr]">
              <Field
                label="Notify in-game"
                htmlFor={`la-delay-${id}`}
                hint="Delay before the swap."
              >
                <NativeSelect
                  id={`la-delay-${id}`}
                  value={delaySeconds}
                  onChange={(e) => setDelaySeconds(e.target.value)}
                >
                  <option value="0">Now (no warning)</option>
                  <option value="30">In 30 seconds</option>
                  <option value="60">In 1 minute</option>
                  <option value="300">In 5 minutes</option>
                  <option value="900">In 15 minutes</option>
                </NativeSelect>
              </Field>
              <Field
                label="Warning message"
                htmlFor={`la-msg-${id}`}
                hint={
                  delaySeconds === "0"
                    ? "Used only when a delay is set."
                    : "Broadcast over chat before the swap."
                }
              >
                <Input
                  id={`la-msg-${id}`}
                  name="warningMessage"
                  maxLength={200}
                  value={warningMessage}
                  onChange={(e) => setWarningMessage(e.target.value)}
                  disabled={delaySeconds === "0"}
                />
              </Field>
            </div>
            {result?.ok === false ? (
              <p className="mt-3 text-sm text-destructive" role="alert">
                {result.error}
              </p>
            ) : null}
            <DialogFooter className="mt-5">
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
              >
                Cancel
              </Button>
              <ActivateSubmit />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ActivateSubmit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" disabled={pending}>
      {pending ? (
        <Loader2 className="size-4 animate-(--animate-block-spin)" />
      ) : (
        <ShieldAlert className="size-4" />
      )}
      {pending ? "Starting..." : "Back up & switch"}
    </Button>
  );
}

// Shared "what doesn't carry over" notice for a loader change, used by the
// switch + apply dialogs so the heads-up the old loader-switch card gave isn't
// lost when loader changes flow through a loadout instead.
function LoaderChangeNotice({ change }: { change: LoaderChange }) {
  return (
    <div className="mt-3 rounded-block border border-warning/45 bg-warning/8 p-3">
      <div className="inline-flex items-center gap-2 font-pixel text-2xs uppercase tracking-[0.16em] text-warning">
        <Replace className="size-3.5" aria-hidden /> Loader change ·{" "}
        {change.from.label} → {change.to.label}
      </div>
      <ul className="mt-2 space-y-1.5 text-sm text-text-secondary">
        {loaderChangeConsequences(change).map((line, i) => (
          <li key={i} className="flex items-start gap-2">
            <Slash className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
            <span>{line}</span>
          </li>
        ))}
      </ul>
      {change.needsWorldMigration ? (
        <div className="mt-3 flex items-start gap-2 rounded-block border border-destructive/55 bg-destructive/15 p-2.5 text-destructive">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p className="text-xs leading-relaxed">
            {change.from.label} stores this world in the{" "}
            {worldStorageFamily(change.from)} format, which {change.to.label} (
            {worldStorageFamily(change.to)} format) can&apos;t load. On an
            existing world this apply is rejected — the server would crash-loop
            with &ldquo;Overworld settings missing.&rdquo; Point this loadout at
            a fresh world, or convert the world first.
          </p>
        </div>
      ) : null}
    </div>
  );
}

// Reconcile the live server to the active loadout (the terraform "apply").
// Shown on the active row when it has drifted ahead of the running container —
// i.e. the loadout was edited in the editor but not yet applied — and in the
// out-of-band banner when the container itself was changed outside Beacon.
export function ApplyLoadoutButton({
  name,
  loaderChange = null,
}: {
  name: string;
  /** When set, the apply changes the loader: surface the same consequences
   *  the switch dialog shows. */
  loaderChange?: LoaderChange | null;
}) {
  const [open, setOpen] = React.useState(false);
  const [delaySeconds, setDelaySeconds] = React.useState("30");
  const [warningMessage, setWarningMessage] = React.useState(
    "The server is applying configuration changes. Please prepare to reconnect.",
  );
  const [result, action] = React.useActionState<LoadoutActivateResult | null, FormData>(
    applyActiveLoadout,
    null,
  );

  return (
    <>
      <Button type="button" variant="primary" size="sm" onClick={() => setOpen(true)}>
        <Play className="size-4" />
        Apply
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form action={action}>
            <input
              type="hidden"
              name="delaySeconds"
              value={delaySeconds === "custom" ? "120" : delaySeconds}
            />
            <DialogHeader>
              <DialogTitle>Apply {name} to the server?</DialogTitle>
              <DialogDescription>
                The server snapshots its world, recreates the container to match
                this loadout&apos;s env + mods + world, then verifies the server. If
                nothing differs, no recreate happens.
              </DialogDescription>
            </DialogHeader>
            {loaderChange ? <LoaderChangeNotice change={loaderChange} /> : null}
            <div className="mt-4 grid gap-3 sm:grid-cols-[10rem_1fr]">
              <Field
                label="Notify in-game"
                htmlFor="apply-delay"
                hint="Delay before the recreate."
              >
                <NativeSelect
                  id="apply-delay"
                  value={delaySeconds}
                  onChange={(e) => setDelaySeconds(e.target.value)}
                >
                  <option value="0">Now (no warning)</option>
                  <option value="30">In 30 seconds</option>
                  <option value="60">In 1 minute</option>
                  <option value="300">In 5 minutes</option>
                  <option value="900">In 15 minutes</option>
                </NativeSelect>
              </Field>
              <Field
                label="Warning message"
                htmlFor="apply-msg"
                hint={
                  delaySeconds === "0"
                    ? "Used only when a delay is set."
                    : "Broadcast over chat before the recreate."
                }
              >
                <Input
                  id="apply-msg"
                  name="warningMessage"
                  maxLength={200}
                  value={warningMessage}
                  onChange={(e) => setWarningMessage(e.target.value)}
                  disabled={delaySeconds === "0"}
                />
              </Field>
            </div>
            {result?.ok === false ? (
              <p className="mt-3 text-sm text-destructive" role="alert">
                {result.error}
              </p>
            ) : null}
            <DialogFooter className="mt-5">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <ApplySubmit />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ApplySubmit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" disabled={pending}>
      {pending ? (
        <Loader2 className="size-4 animate-(--animate-block-spin)" />
      ) : (
        <Play className="size-4" />
      )}
      {pending ? "Applying..." : "Back up & apply"}
    </Button>
  );
}

function RowMoreMenu({ loadout }: { loadout: LoadoutSummary }) {
  const [copyOpen, setCopyOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`More actions for ${loadout.name}`}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem asChild>
            <Link href={`/admin/server/loadouts/${loadout.id}`}>
              <Pencil className="size-4" aria-hidden /> Customize…
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setCopyOpen(true)}>
            <Copy className="size-4" aria-hidden /> Duplicate…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            tone="destructive"
            onSelect={() => setDeleteOpen(true)}
          >
            <Trash2 className="size-4" aria-hidden /> Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <CopyDialog
        id={loadout.id}
        name={loadout.name}
        open={copyOpen}
        onOpenChange={setCopyOpen}
      />
      <DeleteDialog
        id={loadout.id}
        name={loadout.name}
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
      />
    </>
  );
}

function CopyDialog({
  id,
  name,
  open,
  onOpenChange,
}: {
  id: string;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [pending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await copyLoadout(null, formData);
      if (result.ok) onOpenChange(false);
      else setError(result.error);
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setError(null);
      }}
    >
      <DialogContent>
        <form onSubmit={handleSubmit}>
          <input type="hidden" name="id" value={id} />
          <DialogHeader>
            <DialogTitle>Duplicate &ldquo;{name}&rdquo;</DialogTitle>
            <DialogDescription>
              Creates a fresh loadout with the same world, mods, and env
              overrides under a new name.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4">
            <Field label="New name" htmlFor={`copy-name-${id}`}>
              <Input
                id={`copy-name-${id}`}
                name="newName"
                defaultValue={`${name} (copy)`}
                required
                maxLength={80}
                autoComplete="off"
              />
            </Field>
            {error ? (
              <p className="mt-2 text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
          </div>
          <DialogFooter className="mt-5">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? (
                <Loader2 className="size-4 animate-(--animate-block-spin)" />
              ) : (
                <Copy className="size-4" />
              )}
              {pending ? "Duplicating..." : "Duplicate"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeleteDialog({
  id,
  name,
  open,
  onOpenChange,
}: {
  id: string;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [pending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await deleteLoadout(null, formData);
      if (result.ok) onOpenChange(false);
      else setError(result.error);
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setError(null);
      }}
    >
      <DialogContent>
        <form onSubmit={handleSubmit}>
          <input type="hidden" name="id" value={id} />
          <DialogHeader>
            <DialogTitle>Delete &ldquo;{name}&rdquo;?</DialogTitle>
            <DialogDescription>
              The saved bundle is removed. The live server is unchanged: it
              keeps running whatever it&apos;s running.
            </DialogDescription>
          </DialogHeader>
          {error ? (
            <p className="mt-3 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <DialogFooter className="mt-5">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={pending}>
              {pending ? (
                <Loader2 className="size-4 animate-(--animate-block-spin)" />
              ) : (
                <Trash2 className="size-4" />
              )}
              {pending ? "Deleting..." : "Delete loadout"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
