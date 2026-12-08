"use client";

import * as React from "react";
import { useFormStatus } from "react-dom";
import { AlertTriangle, Power, PowerOff, RotateCw } from "lucide-react";

import {
  startRestart,
  startStop,
  startStart,
  type LifecycleActionResult,
} from "@/lib/actions/lifecycle";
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

export type LifecycleAction = "restart" | "stop" | "start";

interface LifecycleActionButtonProps {
  action: LifecycleAction;
  disabledReason?: string | null;
  variant?: "primary" | "secondary" | "destructive" | "outline";
  size?: "sm" | "md" | "lg";
  label?: string;
}

const COPY: Record<
  LifecycleAction,
  {
    title: string;
    description: string;
    confirmLabel: string;
    submitVariant: "primary" | "destructive";
    icon: React.ReactNode;
  }
> = {
  restart: {
    title: "Restart Minecraft",
    description:
      "Players online will be disconnected. The server typically returns in 30–90 seconds; the operation page will stream live progress from stop → healthcheck → server ping.",
    confirmLabel: "Confirm restart",
    submitVariant: "destructive",
    icon: <RotateCw />,
  },
  stop: {
    title: "Stop Minecraft",
    description:
      "Players online will be disconnected. Paper will flush the world during a 45-second grace window before SIGKILL fires. The server will stay offline until you start it again.",
    confirmLabel: "Confirm stop",
    submitVariant: "destructive",
    icon: <PowerOff />,
  },
  start: {
    title: "Start Minecraft",
    description:
      "Boots the container from a stopped state. The operation page streams every phase; completion waits for the server to confirm it is accepting commands.",
    confirmLabel: "Start server",
    submitVariant: "primary",
    icon: <Power />,
  },
};

export function LifecycleActionButton({
  action,
  disabledReason,
  variant,
  size = "md",
  label,
}: LifecycleActionButtonProps) {
  const [open, setOpen] = React.useState(false);
  const [result, setResult] = React.useState<LifecycleActionResult | null>(null);
  const [delaySeconds, setDelaySeconds] = React.useState<string>("0");
  const [customDelaySeconds, setCustomDelaySeconds] = React.useState<string>("120");
  const [warningMessage, setWarningMessage] = React.useState<string>("");
  const copy = COPY[action];
  // Start has no warning surface: the server is offline before it runs, so
  // there's nothing to broadcast to. Stop/Restart get the full delay UX.
  const supportsWarning = action !== "start";
  const formAction = async (formData: FormData) => {
    const runner =
      action === "restart"
        ? startRestart
        : action === "stop"
          ? startStop
          : startStart;
    const res = await runner(null, formData);
    setResult(res);
  };

  const computedVariant =
    variant ??
    (action === "restart"
      ? "destructive"
      : action === "stop"
        ? "outline"
        : "primary");
  const computedLabel = label ?? actionDefaultLabel(action);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setResult(null);
          setDelaySeconds("0");
          setCustomDelaySeconds("120");
          setWarningMessage("");
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant={computedVariant}
          size={size}
          disabled={Boolean(disabledReason)}
          title={disabledReason ?? undefined}
        >
          {copy.icon}
          {computedLabel}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="inline-flex items-center gap-2">
            <AlertTriangle className="size-5 text-warning" />
            {copy.title}
          </DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        <form action={formAction} className="space-y-4">
          <input
            type="hidden"
            name="delaySeconds"
            value={delaySeconds === "custom" ? customDelaySeconds : delaySeconds}
          />
          <Field
            label="Reason (optional)"
            htmlFor={`${action}-reason`}
            hint="Stored in the audit log so the team knows why."
          >
            <Input
              id={`${action}-reason`}
              name="reason"
              maxLength={200}
              placeholder={reasonPlaceholder(action)}
              autoFocus
            />
          </Field>
          {supportsWarning ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[10rem_1fr]">
              <Field
                label="Notify in-game"
                htmlFor={`${action}-delay`}
                hint="Delay before the action runs."
              >
                <NativeSelect
                  id={`${action}-delay`}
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
                htmlFor={`${action}-warning`}
                hint={
                  delaySeconds === "0"
                    ? "Used only when a delay is set."
                    : "Broadcast to every online player via tellraw."
                }
              >
                <Input
                  id={`${action}-warning`}
                  name="warningMessage"
                  maxLength={200}
                  value={warningMessage}
                  onChange={(e) => setWarningMessage(e.target.value)}
                  placeholder={defaultWarningPlaceholder(action)}
                  disabled={delaySeconds === "0"}
                />
              </Field>
              {delaySeconds === "custom" ? (
                <Field
                  label="Custom delay"
                  htmlFor={`${action}-custom-delay`}
                  hint="1 to 1800 seconds."
                  className="sm:col-span-2"
                >
                  <Input
                    id={`${action}-custom-delay`}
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
          ) : null}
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
            <ActionSubmit
              variant={copy.submitVariant}
              icon={copy.icon}
              label={copy.confirmLabel}
            />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ActionSubmit({
  variant,
  icon,
  label,
}: {
  variant: "primary" | "destructive";
  icon: React.ReactNode;
  label: string;
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variant} disabled={pending}>
      <span
        className={
          pending
            ? "inline-flex items-center [&_svg]:animate-(--animate-block-spin)"
            : "inline-flex items-center"
        }
        aria-hidden
      >
        {icon}
      </span>
      {pending ? "Working…" : label}
    </Button>
  );
}

function actionDefaultLabel(action: LifecycleAction): string {
  if (action === "restart") return "Restart";
  if (action === "stop") return "Stop";
  return "Start";
}

function reasonPlaceholder(action: LifecycleAction): string {
  if (action === "restart") return "e.g. apply config change";
  if (action === "stop") return "e.g. maintenance window";
  return "e.g. server back online after maintenance";
}

function defaultWarningPlaceholder(action: LifecycleAction): string {
  if (action === "restart") return "Server is restarting shortly: please find a safe spot.";
  return "Server is going down for maintenance.";
}
