"use client";

import * as React from "react";
import { Check, TriangleAlert } from "lucide-react";

import type { SettingsSaveState } from "@/lib/actions/settings-state";
import { INITIAL_SETTINGS_SAVE } from "@/lib/actions/settings-state";

type Action = (
  prev: SettingsSaveState,
  formData: FormData,
) => Promise<SettingsSaveState>;

type RenderProps = {
  pending: boolean;
  state: SettingsSaveState;
};

/**
 * Tiny client wrapper that turns a settings server action into a form with
 * inline save feedback. The page renders its fields as a child render-prop so
 * the form layout stays in the (server-rendered) page, while the wrapper
 * supplies `useActionState` and the success/error banner.
 *
 * Why this exists: the beacon admin pages previously used bare
 * `<form action={serverAction}>` with void-returning actions. A save just
 * re-rendered the page silently, so the operator had no signal whether the
 * write happened, failed, or hit a validation issue. The pattern here keeps
 * the action server-side but routes its return value into a banner the
 * operator can actually see.
 */
export function SettingsForm({
  action,
  className,
  children,
}: {
  action: Action;
  className?: string;
  children: React.ReactNode | ((render: RenderProps) => React.ReactNode);
}) {
  const [state, formAction, pending] = React.useActionState(
    action,
    INITIAL_SETTINGS_SAVE,
  );
  const rendered =
    typeof children === "function"
      ? (children as (r: RenderProps) => React.ReactNode)({ pending, state })
      : children;
  return (
    <form action={formAction} className={className}>
      {rendered}
      <SaveBanner state={state} />
    </form>
  );
}

/**
 * The inline "Saved" / error banner. Keyed on `savedAt` so a back-to-back
 * save of identical values still flashes a fresh confirmation rather than
 * showing nothing at all.
 */
function SaveBanner({ state }: { state: SettingsSaveState }) {
  if (state.savedAt === 0) return null;
  if (state.ok) {
    return (
      <p
        key={state.savedAt}
        role="status"
        aria-live="polite"
        className="mt-3 flex items-center gap-2 rounded-block border border-success/45 bg-success/10 px-3 py-2 text-xs leading-snug text-accent-foreground"
      >
        <Check className="size-3.5 shrink-0" aria-hidden />
        Saved.
      </p>
    );
  }
  return (
    <p
      key={state.savedAt}
      role="status"
      aria-live="polite"
      className="mt-3 flex items-start gap-2 rounded-block border border-destructive/45 bg-destructive/10 px-3 py-2 text-xs leading-snug text-destructive"
    >
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>{state.error ?? "Save failed."}</span>
    </p>
  );
}
