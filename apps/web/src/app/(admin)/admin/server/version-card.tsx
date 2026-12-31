"use client";

import * as React from "react";
import { ManagedSettingLink, managedPanelStyle } from "@/components/managed-settings";
import { useFormStatus } from "react-dom";
import { AlertTriangle, ArrowRight, Cpu, Loader2 } from "lucide-react";

import { classifyMinecraftVersionChange } from "@beacon/shared/minecraft-version";

import {
  startRecreate,
  type LifecycleActionResult,
} from "@/lib/actions/lifecycle";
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
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { MinecraftVersionInput } from "@/components/minecraft-version-input";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";
import { Switch } from "@thoughts-on-things/beacon-ui";

export interface VersionCardModel {
  // The version currently baked into the running container's env.
  containerVersion: string | null;
  readOnly: boolean;
  // The managed override persisted in sqlite. Falsy = no override yet.
  managedVersion: string | null;
  // Whether the admin-rpc inspect succeeded. False means we can't trust
  // `containerVersion` and shouldn't offer the bump action.
  containerAvailable: boolean;
  // Live-running server's reported version from the server status ping, or null
  // when the server is offline.
  reportedVersion: string | null;
  // Whether any lifecycle operation is already in flight: recreate
  // shares the single-flight queue with restart/stop/start so we
  // pre-disable the button to match the backend behavior.
  operationInFlight: boolean;
  // Set when the server's runtime serves one Minecraft version (Pumpkin), so
  // there is nothing to change it to.
  fixedVersion: { loaderLabel: string; version: string } | null;
}

export function VersionCard({ model }: { model: VersionCardModel }) {
  const [open, setOpen] = React.useState(false);
  const [result, setResult] = React.useState<LifecycleActionResult | null>(null);
  const [targetVersion, setTargetVersion] = React.useState("");
  const [delaySeconds, setDelaySeconds] = React.useState<string>("0");
  const [customDelaySeconds, setCustomDelaySeconds] = React.useState<string>("120");
  const [warningMessage, setWarningMessage] = React.useState<string>("");
  const [allowUnsafeVersionDowngrade, setAllowUnsafeVersionDowngrade] =
    React.useState(false);

  const disabledReason = model.fixedVersion
    ? `${model.fixedVersion.loaderLabel} runs Minecraft ${model.fixedVersion.version} only`
    : !model.containerAvailable
    ? "Cannot read container: admin-rpc may be offline"
    : model.operationInFlight
      ? "Another operation is already running"
      : null;

  const currentVersionLabel =
    model.reportedVersion ??
    model.managedVersion ??
    model.containerVersion ??
    "—";
  const currentVersionForSafety =
    model.containerVersion ?? model.managedVersion ?? model.reportedVersion ?? "";
  const debouncedTargetVersion = useDebouncedValue(targetVersion, 450);
  const settledTargetVersion = debouncedTargetVersion === targetVersion;
  const versionChange = settledTargetVersion && debouncedTargetVersion.trim()
    ? classifyMinecraftVersionChange(currentVersionForSafety, debouncedTargetVersion.trim())
    : null;
  const downgradeChange =
    versionChange?.kind === "downgrade" ? versionChange : null;
  const unsafeVersionDowngrade = downgradeChange !== null;
  const downgradeBypassAllowed =
    unsafeVersionDowngrade && allowUnsafeVersionDowngrade;

  const formAction = async (formData: FormData) => {
    const next = String(formData.get("targetVersion") ?? "").trim();
    if (!next) {
      setResult({ ok: false, error: "Version is required" });
      return;
    }
    formData.set(
      "envOverridesJson",
      JSON.stringify({ VERSION: next }),
    );
    if (downgradeBypassAllowed) {
      formData.set("allowUnsafeVersionDowngrade", "true");
    }
    const res = await startRecreate(null, formData);
    setResult(res);
  };

  return (
    <Card className={model.readOnly ? managedPanelStyle : undefined}>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="inline-flex items-center gap-2">
              <Cpu className="size-4 text-text-faint" /> Minecraft version
            </CardTitle>
            <CardDescription>
              {model.readOnly
                ? "The active loadout sets the Minecraft version."
                : "Change the server to an explicit Minecraft version while keeping the world."}
            </CardDescription>
          </div>
          <Dialog
            open={!model.readOnly && open}
            onOpenChange={(next) => {
              setOpen(next);
              if (!next) {
                setResult(null);
                setTargetVersion("");
                setDelaySeconds("0");
                setWarningMessage("");
                setAllowUnsafeVersionDowngrade(false);
              }
            }}
          >
            {model.readOnly ? <ManagedSettingLink /> : (
              <DialogTrigger asChild>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={Boolean(disabledReason)}
                  title={disabledReason ?? undefined}
                >
                  Change version
                  <ArrowRight />
                </Button>
              </DialogTrigger>
            )}
            <DialogContent>
              <DialogHeader>
                <DialogTitle className="inline-flex items-center gap-2">
                  <AlertTriangle className="size-5 text-warning" />
                  Change Minecraft version
                </DialogTitle>
                <DialogDescription>
                  Snapshots the world, then restarts the server on the version
                  you pick. Usually 1–3 minutes of downtime, plus the snapshot.
                </DialogDescription>
              </DialogHeader>
              <form action={formAction} className="space-y-4">
                <input
                  type="hidden"
                  name="delaySeconds"
                  value={delaySeconds === "custom" ? customDelaySeconds : delaySeconds}
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Current version">
                    <div className="font-mono text-sm text-foreground">
                      {currentVersionLabel}
                    </div>
                  </Field>
                  <Field
                    label="Target version"
                    htmlFor="targetVersion"
                  >
                    <MinecraftVersionInput
                      id="targetVersion"
                      name="targetVersion"
                      value={targetVersion}
                      onValueChange={setTargetVersion}
                      placeholder="26.3"
                      autoFocus
                      inputMode="decimal"
                      pattern="[0-9]+[.][0-9]+([.][0-9]+){0,2}"
                      maxLength={32}
                      required
                    />
                  </Field>
                </div>
                <Field
                  label="Reason (optional)"
                  htmlFor="recreate-reason"
                  hint="Stored in the audit log."
                >
                  <Input
                    id="recreate-reason"
                    name="reason"
                    maxLength={200}
                    placeholder="e.g. everyone updated"
                  />
                </Field>
                {versionChange?.kind === "upgrade" ? (
                  <p className="rounded-block border border-border-strong bg-muted/20 px-3 py-2.5 text-sm text-text-secondary">
                    Minecraft converts the world to {versionChange.target} the
                    first time it opens, and older versions can&apos;t open it
                    after that. Beacon snapshots the world first, so you can
                    restore that to go back.
                  </p>
                ) : null}
                {downgradeChange ? (
                  <div className="space-y-3 rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2.5 text-sm text-destructive">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                      <div>
                        <p className="font-medium">
                          Downgrade from{" "}
                          <code className="font-mono">
                            {downgradeChange.current}
                          </code>{" "}
                          to{" "}
                          <code className="font-mono">
                            {downgradeChange.target}
                          </code>
                          .
                        </p>
                        <p className="mt-1 text-xs leading-relaxed">
                          Existing world data may not load safely on older MC
                          versions. Rollback restores the old container/env,
                          not world mutations.
                        </p>
                      </div>
                    </div>
                    <label className="flex items-center justify-between gap-3 rounded-block border border-destructive/40 bg-background/40 px-3 py-2 text-xs text-text-secondary">
                      <span>Allow downgrade attempt</span>
                      <Switch
                        checked={downgradeBypassAllowed}
                        onCheckedChange={setAllowUnsafeVersionDowngrade}
                        aria-label="Bypass unsafe downgrade guard"
                      />
                    </label>
                  </div>
                ) : null}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[10rem_1fr]">
                  <Field
                    label="Notify in-game"
                    htmlFor="recreate-delay"
                    hint="Delay before the recreate runs."
                  >
                    <NativeSelect
                      id="recreate-delay"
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
                    htmlFor="recreate-warning"
                    hint={
                      delaySeconds === "0"
                        ? "Used only when a delay is set."
                        : "Broadcast to every online player via tellraw."
                    }
                  >
                    <Input
                      id="recreate-warning"
                      name="warningMessage"
                      maxLength={200}
                      value={warningMessage}
                      onChange={(e) => setWarningMessage(e.target.value)}
                      placeholder="Server is upgrading shortly: please find a safe spot."
                      disabled={delaySeconds === "0"}
                    />
                  </Field>
                  {delaySeconds === "custom" ? (
                    <Field
                      label="Custom delay"
                      htmlFor="recreate-custom-delay"
                      hint="1 to 1800 seconds."
                      className="sm:col-span-2"
                    >
                      <Input
                        id="recreate-custom-delay"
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
                  <RecreateSubmit
                    disabled={
                      unsafeVersionDowngrade && !downgradeBypassAllowed
                    }
                  />
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <FieldTile
            label="Live"
            value={
              model.reportedVersion ? (
                <span className="font-mono">{model.reportedVersion}</span>
              ) : (
                <span className="text-text-faint">Offline</span>
              )
            }
            hint="Reported by the server"
          />
          <FieldTile
            label="Container"
            value={
              model.containerAvailable ? (
                <span className="font-mono">
                  {model.containerVersion ?? "—"}
                </span>
              ) : (
                <span className="text-text-faint">Unknown</span>
              )
            }
            hint="VERSION env on the running container"
          />
          <FieldTile
            label="Managed override"
            value={
              model.managedVersion ? (
                <span className="inline-flex items-center gap-2">
                  <Badge tone="primary" size="sm">
                    Pinned
                  </Badge>
                  <span className="font-mono">{model.managedVersion}</span>
                </span>
              ) : (
                <span className="text-text-faint">None (uses .env)</span>
              )
            }
            hint="Persisted in sqlite settings"
          />
        </dl>
      </CardContent>
    </Card>
  );
}

function RecreateSubmit({ disabled = false }: { disabled?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="destructive" disabled={pending || disabled}>
      {pending ? (
        <Loader2 className="animate-(--animate-block-spin)" />
      ) : (
        <ArrowRight />
      )}
      {pending ? "Working…" : "Confirm recreate"}
    </Button>
  );
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = React.useState(value);

  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

function FieldTile({
  label,
  value,
  hint,
}: {
  label: string;
  value: React.ReactNode;
  hint: string;
}) {
  return (
    <div className="rounded-block border border-border-strong bg-muted/30 p-3 shadow-(--shadow-block-sm)">
      <div className="font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
        {label}
      </div>
      <div className="mt-1 text-sm">{value}</div>
      <div className="mt-0.5 truncate text-2xs text-text-faint">{hint}</div>
    </div>
  );
}
