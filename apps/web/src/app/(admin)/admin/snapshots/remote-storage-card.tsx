"use client";

import * as React from "react";
import {
  AlertCircle,
  CheckCircle2,
  CloudDownload,
  CloudUpload,
  HardDrive,
  Loader2,
  Pencil,
  Plug,
  Plus,
  Trash2,
} from "lucide-react";

import type { RedactedRemote } from "@beacon/shared/backup-remotes-service";
import {
  deleteRemote,
  saveRemote,
  testRemote,
  type RemoteActionResult,
} from "@/lib/actions/snapshot-remotes";
import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";
import { Switch } from "@thoughts-on-things/beacon-ui";

import { RecoverFromRemoteDialog } from "./recover-dialog";

// Mirrors `S3_PROVIDERS` in the shared service. Hard-coded here so this
// client component doesn't pull the server-only service module into the
// browser bundle: the server schema is still the validation authority.
const S3_PROVIDERS = ["AWS", "Cloudflare", "Backblaze", "Wasabi", "Other"] as const;

function remoteTarget(remote: RedactedRemote): string {
  const path = [remote.bucket, remote.prefix].filter(Boolean).join("/");
  return `${remote.provider} · ${path}`;
}

export function RemoteStorageCard({ remotes }: { remotes: RedactedRemote[] }) {
  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div className="space-y-1.5">
          <CardTitle className="inline-flex items-center gap-2">
            <CloudUpload className="size-4 text-text-faint" /> Remote storage
          </CardTitle>
          <CardDescription>
            After each snapshot the archive is copied to S3-compatible storage,
            so a lost host disk doesn’t mean lost snapshots — and you can pull
            one back from here.
          </CardDescription>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <RecoverFromRemoteDialog remotes={remotes}>
            <Button variant="outline" size="sm">
              <CloudDownload /> Restore from remote
            </Button>
          </RecoverFromRemoteDialog>
          <RemoteDialog>
            <Button variant="secondary" size="sm">
              <Plus /> Add remote
            </Button>
          </RemoteDialog>
        </div>
      </CardHeader>
      <CardContent>
        {remotes.length === 0 ? (
          <EmptyState
            icon={<HardDrive />}
            title="No offsite copies yet"
            description="Add an S3-compatible bucket (Cloudflare R2, Backblaze B2, Wasabi, or AWS) to copy every snapshot offsite. Already have backups in a bucket? Use “Restore from remote” to pull them onto this host."
          />
        ) : (
          <ul className="divide-y divide-border/60">
            {remotes.map((remote) => (
              <RemoteRow key={remote.id} remote={remote} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function RemoteRow({ remote }: { remote: RedactedRemote }) {
  const [test, setTest] = React.useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [testing, startTest] = React.useTransition();
  const [deleting, startDelete] = React.useTransition();
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);

  const onTest = () => {
    setTest(null);
    startTest(async () => setTest(await testRemote(remote.id)));
  };
  const onConfirmDelete = () => {
    setDeleteError(null);
    startDelete(async () => {
      const res = await deleteRemote(remote.id);
      if (res.ok) setConfirmOpen(false);
      else setDeleteError(res.error);
    });
  };

  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      <span
        className="grid size-9 shrink-0 place-items-center rounded-block border border-border-strong bg-muted/40 text-text-faint shadow-(--shadow-block-sm)"
        aria-hidden
      >
        <HardDrive className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-display text-foreground">
            {remote.label}
          </span>
          {remote.enabled ? (
            <Badge tone="success" size="sm">
              Enabled
            </Badge>
          ) : (
            <Badge tone="muted" size="sm">
              Disabled
            </Badge>
          )}
        </div>
        <div className="mt-0.5 truncate font-mono text-2xs text-text-faint">
          {remoteTarget(remote)}
        </div>
        {test ? (
          <p
            className={`mt-1 inline-flex items-start gap-1.5 text-xs ${
              test.ok ? "text-success" : "text-destructive"
            }`}
          >
            {test.ok ? (
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            ) : (
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            )}
            <span className="break-words">{test.message}</span>
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          onClick={onTest}
          disabled={testing}
          title="Test connection"
        >
          {testing ? (
            <Loader2 className="animate-(--animate-block-spin)" />
          ) : (
            <Plug />
          )}
          Test
        </Button>
        <RemoteDialog editing={remote}>
          <Button variant="ghost" size="icon-sm" title="Edit remote">
            <Pencil />
          </Button>
        </RemoteDialog>
        <Dialog
          open={confirmOpen}
          onOpenChange={(o) => {
            setConfirmOpen(o);
            if (!o) setDeleteError(null);
          }}
        >
          <DialogTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              title="Remove remote"
              className="text-text-faint hover:text-destructive"
            >
              <Trash2 />
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="inline-flex items-center gap-2">
                <Trash2 className="size-4 text-destructive" /> Remove remote
              </DialogTitle>
              <DialogDescription>
                Stop copying snapshots to{" "}
                <span className="font-medium text-foreground">
                  {remote.label}
                </span>
                ? Existing offsite copies in that bucket are left untouched —
                this only removes the destination from future snapshots.
              </DialogDescription>
            </DialogHeader>
            {deleteError ? (
              <p className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive">
                {deleteError}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                variant="ghost"
                onClick={() => setConfirmOpen(false)}
                disabled={deleting}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={onConfirmDelete}
                disabled={deleting}
              >
                {deleting ? (
                  <Loader2 className="animate-(--animate-block-spin)" />
                ) : (
                  <Trash2 />
                )}
                Remove remote
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </li>
  );
}

export function RemoteDialog({
  editing,
  children,
}: {
  editing?: RedactedRemote;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const [result, setResult] = React.useState<RemoteActionResult | null>(null);
  const [pending, startSave] = React.useTransition();

  const formAction = (formData: FormData) => {
    startSave(async () => {
      const res = await saveRemote(null, formData);
      setResult(res);
      if (res.ok) {
        setOpen(false);
        setResult(null);
      }
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setResult(null);
      }}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="max-h-[88vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="inline-flex items-center gap-2">
            <CloudUpload className="size-5 text-primary" />
            {editing ? "Edit remote" : "Add snapshot remote"}
          </DialogTitle>
          <DialogDescription>
            An S3-compatible bucket: Cloudflare R2, Backblaze B2, Wasabi, or
            AWS. Snapshots upload here automatically once enabled. The secret
            key stays on the server; it’s never shown again after saving.
          </DialogDescription>
        </DialogHeader>
        <form action={formAction} className="space-y-4">
          {editing ? <input type="hidden" name="id" value={editing.id} /> : null}

          <Field
            label="Label"
            htmlFor="remote-label"
            hint="A name for this destination, shown in the snapshots page."
          >
            <Input
              id="remote-label"
              name="label"
              required
              maxLength={80}
              defaultValue={editing?.label ?? ""}
              placeholder="Backblaze B2"
              autoFocus
            />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Storage provider" htmlFor="s3-provider">
              <NativeSelect
                id="s3-provider"
                name="provider"
                defaultValue={editing?.provider ?? "Cloudflare"}
              >
                {S3_PROVIDERS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Bucket" htmlFor="s3-bucket">
              <Input
                id="s3-bucket"
                name="bucket"
                required
                maxLength={200}
                defaultValue={editing?.bucket ?? ""}
                placeholder="minecraft-backups"
              />
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field
              label="Region"
              htmlFor="s3-region"
              optional
              hint="e.g. us-east-1, or auto for R2."
            >
              <Input
                id="s3-region"
                name="region"
                maxLength={80}
                defaultValue={editing?.region ?? ""}
                placeholder="auto"
              />
            </Field>
            <Field
              label="Key prefix"
              htmlFor="s3-prefix"
              optional
              hint="Folder inside the bucket."
            >
              <Input
                id="s3-prefix"
                name="prefix"
                maxLength={200}
                defaultValue={editing?.prefix ?? ""}
                placeholder="server/backups"
              />
            </Field>
          </div>

          <Field
            label="Endpoint"
            htmlFor="s3-endpoint"
            optional
            hint="Leave blank for AWS. Required for R2, B2, Wasabi, MinIO."
          >
            <Input
              id="s3-endpoint"
              name="endpoint"
              maxLength={300}
              defaultValue={editing?.endpoint ?? ""}
              placeholder="https://<account>.r2.cloudflarestorage.com"
            />
          </Field>

          <Field label="Access key ID" htmlFor="s3-access-key">
            <Input
              id="s3-access-key"
              name="accessKeyId"
              required
              maxLength={300}
              defaultValue={editing?.accessKeyId ?? ""}
              autoComplete="off"
            />
          </Field>

          <Field
            label="Secret access key"
            htmlFor="s3-secret-key"
            hint={
              editing?.hasSecretAccessKey
                ? "Leave blank to keep the stored secret key."
                : undefined
            }
          >
            <Input
              id="s3-secret-key"
              name="secretAccessKey"
              type="password"
              autoComplete="off"
              required={!editing?.hasSecretAccessKey}
              placeholder={
                editing?.hasSecretAccessKey ? "••••••••••••" : undefined
              }
            />
          </Field>

          <div className="flex items-center justify-between gap-3 rounded-block border border-border/60 bg-muted/30 px-3 py-2.5">
            <div>
              <p className="text-sm font-medium text-text-secondary">Enabled</p>
              <p className="text-xs text-text-faint">
                Disabled remotes are kept but skipped during snapshots.
              </p>
            </div>
            <Switch
              name="enabled"
              defaultChecked={editing ? editing.enabled : true}
            />
          </div>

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
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? (
                <Loader2 className="animate-(--animate-block-spin)" />
              ) : (
                <CloudUpload />
              )}
              {pending ? "Saving…" : "Save remote"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
