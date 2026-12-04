"use client";

import * as React from "react";
import {
  AlertCircle,
  Check,
  KeyRound,
  Loader2,
  Lock,
  ShieldCheck,
} from "lucide-react";

import {
  repairEngineAccess,
  saveEngine,
  revealRepoPassword,
  type EngineConfig,
} from "@/lib/actions/snapshot-engine";
import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { CopyButton } from "@thoughts-on-things/beacon-ui";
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

// Storage engine + encryption. The encryption password is the one piece of DR
// state an admin must save themselves: this card is where they retrieve it.
export function StorageCard({ engine }: { engine: EngineConfig }) {
  const [config, setConfig] = React.useState(engine);
  const [engineChoice, setEngineChoice] = React.useState(engine.engine);
  const [encrypted, setEncrypted] = React.useState(engine.encrypted);
  const [pending, startTransition] = React.useTransition();
  const [status, setStatus] = React.useState<"idle" | "saved" | "error">("idle");
  const [error, setError] = React.useState<string | null>(null);
  const [revealed, setRevealed] = React.useState<string | null>(null);

  const dirty = engineChoice !== config.engine || encrypted !== config.encrypted;
  // Encryption can't flip in place once the repo exists.
  const encryptionLocked = config.initialized;

  const save = () => {
    setError(null);
    startTransition(async () => {
      const res = await saveEngine({ engine: engineChoice, encrypted });
      if (res.ok) {
        setConfig(res.config);
        setStatus("saved");
        if (res.config.revealedPassword) setRevealed(res.config.revealedPassword);
      } else {
        setStatus("error");
        setError(res.error);
      }
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="inline-flex items-center gap-2">
          <ShieldCheck className="size-4 text-text-faint" /> Storage &amp; encryption
        </CardTitle>
        <CardDescription>
          How world bytes are stored on disk. Restic deduplicates and only
          stores what changed between snapshots; encryption protects the
          repository at rest.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="Engine"
            htmlFor="engine"
            hint={
              engineChoice === "restic"
                ? "Deduplicated + incremental."
                : "Plain tar.gz archives (no dedup)."
            }
          >
            <NativeSelect
              id="engine"
              value={engineChoice}
              onChange={(e) => setEngineChoice(e.target.value as "restic" | "tar")}
            >
              <option value="restic">Restic (deduplicated)</option>
              <option value="tar">Tar archives</option>
            </NativeSelect>
          </Field>
          <div className="flex items-start justify-between gap-3 rounded-block border border-border/60 bg-muted/30 px-3 py-2.5">
            <div>
              <p className="inline-flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                <Lock className="size-3.5" /> Encrypt repository
              </p>
              <p className="text-xs text-text-faint">
                {encryptionLocked
                  ? "Locked — the repository already exists."
                  : "For offsite copies you don't fully trust. Local backups sit beside the world, so it adds little there — and a lost password makes backups unrecoverable."}
              </p>
            </div>
            <Switch
              checked={encrypted}
              disabled={encryptionLocked}
              onCheckedChange={setEncrypted}
            />
          </div>
        </div>

        {error ? (
          <p className="inline-flex items-center gap-1.5 text-xs text-destructive">
            <AlertCircle className="size-3.5 shrink-0" /> {error}
          </p>
        ) : null}

        {/* A freshly-generated password from a save lands here. */}
        {revealed ? <PasswordReveal value={revealed} fresh /> : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Badge tone={config.engine === "restic" ? "primary" : "muted"} size="sm">
              {config.engine === "restic" ? "Restic" : "Tar"}
            </Badge>
            {config.encrypted ? (
              <Badge tone="success" size="sm">
                Encrypted
              </Badge>
            ) : (
              <Badge tone="muted" size="sm">
                Not encrypted
              </Badge>
            )}
            {status === "saved" && !dirty ? (
              <span className="inline-flex items-center gap-1 text-xs text-success">
                <Check className="size-3.5" /> Saved
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {config.engine === "restic" ? (
              <RepairAccessButton
                onRepaired={(next) => {
                  setConfig(next);
                  setEngineChoice(next.engine);
                  setEncrypted(next.encrypted);
                  setRevealed(null);
                  setStatus("saved");
                }}
              />
            ) : null}
            {config.encrypted ? <RevealPasswordButton /> : null}
            <Button size="sm" onClick={save} disabled={pending || !dirty}>
              {pending ? <Loader2 className="animate-(--animate-block-spin)" /> : null}
              Save
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function RepairAccessButton({ onRepaired }: { onRepaired: (config: EngineConfig) => void }) {
  const [open, setOpen] = React.useState(false);
  const [encrypted, setEncrypted] = React.useState(true);
  const [password, setPassword] = React.useState("");
  const [pending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);

  const reset = () => {
    setEncrypted(true);
    setPassword("");
    setError(null);
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const res = await repairEngineAccess({
        encrypted,
        password: encrypted ? password : "",
      });
      if (res.ok) {
        onRepaired(res.config);
        setOpen(false);
        reset();
      } else {
        setError(res.error);
      }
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
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <KeyRound /> Repair access
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle className="inline-flex items-center gap-2">
              <KeyRound className="size-4" /> Repair repository access
            </DialogTitle>
            <DialogDescription>
              Use this when an existing restic repository cannot be unlocked
              after an upgrade or restore. Beacon verifies the settings before
              saving them.
            </DialogDescription>
          </DialogHeader>

          <div className="flex items-start justify-between gap-3 rounded-block border border-border/60 bg-muted/30 px-3 py-2.5">
            <div>
              <p className="inline-flex items-center gap-1.5 text-sm font-medium text-text-secondary">
                <Lock className="size-3.5" /> Repository is encrypted
              </p>
              <p className="text-xs text-text-faint">
                Turn this off only for a repository created without a password.
              </p>
            </div>
            <Switch checked={encrypted} onCheckedChange={setEncrypted} />
          </div>

          {encrypted ? (
            <Field
              label="Repository password"
              htmlFor="repair-repo-password"
              hint="The original restic repository password for this backups directory."
            >
              <Input
                id="repair-repo-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="restic repository password"
                autoComplete="off"
              />
            </Field>
          ) : null}

          {error ? (
            <p className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || (encrypted && !password.trim())}>
              {pending ? <Loader2 className="animate-(--animate-block-spin)" /> : null}
              Verify &amp; save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RevealPasswordButton() {
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [password, setPassword] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const reveal = () => {
    setError(null);
    startTransition(async () => {
      const res = await revealRepoPassword();
      if (res.ok) setPassword(res.password);
      else setError(res.error);
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setPassword(null);
          setError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm" onClick={reveal}>
          <KeyRound /> Repository password
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="inline-flex items-center gap-2">
            <KeyRound className="size-4" /> Repository password
          </DialogTitle>
          <DialogDescription>
            Save this somewhere safe. Without it, an encrypted backup repository
            cannot be restored — Beacon cannot recover it for you.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        ) : pending || !password ? (
          <p className="inline-flex items-center gap-2 text-sm text-text-faint">
            <Loader2 className="size-4 animate-(--animate-block-spin)" /> Loading…
          </p>
        ) : (
          <PasswordReveal value={password} />
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PasswordReveal({ value, fresh }: { value: string; fresh?: boolean }) {
  return (
    <div className="rounded-block border border-border-strong bg-muted/30 p-3">
      {fresh ? (
        <p className="mb-2 text-xs text-warning">
          A new repository password was generated. Save it now — it is shown
          once.
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-block bg-background px-2 py-1.5 font-mono text-sm text-foreground">
          {value}
        </code>
        <CopyButton value={value} />
      </div>
    </div>
  );
}
