"use client";

import * as React from "react";
import { motion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Circle,
  Gamepad2,
  Loader2,
  TriangleAlert,
} from "lucide-react";

import type { OnboardingSettings } from "@/lib/onboarding-settings-policy";
import { Button } from "@thoughts-on-things/beacon-ui";
import { type JoinExperienceMode } from "./join-shared";

/* -------------------------------------------------------------------------- */
/* Act 1: welcome                                                            */
/* -------------------------------------------------------------------------- */

export function WelcomeAct({
  copy,
  checklist,
  mode = "invite",
  onContinue,
}: {
  copy: string;
  checklist: OnboardingSettings["checklist"];
  mode?: JoinExperienceMode;
  onContinue: () => void;
}) {
  return (
    <div className="flex flex-col gap-3.5">
      <p className="text-sm leading-relaxed text-muted-foreground text-pretty">
        {copy}
      </p>
      {checklist.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {checklist.slice(0, 3).map((item) => (
            <li key={item.title} className="flex items-start gap-2 text-xs">
              <CheckCircle2
                className="mt-0.5 size-3.5 shrink-0 text-primary"
                aria-hidden
              />
              <span className="leading-relaxed text-text-muted">
                <strong className="font-semibold text-text-secondary">
                  {item.title}.
                </strong>{" "}
                {item.body}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <Button type="button" size="lg" className="mt-0.5" onClick={onContinue}>
        {mode === "claim" ? "Begin claim" : "Claim your seat"}
        <ArrowRight />
      </Button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Act 2: Minecraft identity                                                 */
/* -------------------------------------------------------------------------- */

export function IdentityAct({
  reduced,
  mode = "invite",
  onBack,
  onConfirm,
}: {
  reduced: boolean;
  mode?: JoinExperienceMode;
  onBack: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="flex flex-col gap-3.5">
      <div>
        <h2 className="font-display text-lg font-semibold text-foreground">
          Minecraft login
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          Use the account that owns your player.
        </p>
      </div>

      <div className="flex items-center gap-4 rounded-block border border-border bg-muted/35 p-3">
        <MysteryHead reduced={reduced} />
        <ul className="flex flex-1 flex-col gap-2 text-xs leading-relaxed text-text-muted">
          <StepLine>We confirm your player at sign-in</StepLine>
          <StepLine>{mode === "claim" ? "Admin seat reserved" : "Invite seat reserved"}</StepLine>
          <StepLine>Your head is revealed on the other side</StepLine>
        </ul>
      </div>

      <div className="mt-0.5 flex items-center gap-2">
        <Button type="button" variant="ghost" size="lg" onClick={onBack}>
          <ArrowLeft />
          Back
        </Button>
        <Button
          type="button"
          size="lg"
          className="flex-1"
          onClick={onConfirm}
        >
          Continue
          <ArrowRight />
        </Button>
      </div>
    </div>
  );
}

// The player's head is unknown until they actually sign in with Minecraft — so
// this is a deliberately blank, "to be revealed" placeholder, not a fake skin.
// The real head is the payoff on /welcome once auth succeeds.
function MysteryHead({ reduced }: { reduced: boolean }) {
  return (
    <div className="relative size-24 shrink-0">
      <div className="relative grid size-24 place-items-center overflow-hidden rounded-block border-2 border-dashed border-border-strong bg-muted">
        {/* Faint pixel grid so it reads as a Minecraft head waiting to load. */}
        <span
          aria-hidden
          className="absolute inset-0 opacity-30 bg-[repeating-linear-gradient(0deg,var(--color-border-strong)_0_1px,transparent_1px_12px),repeating-linear-gradient(90deg,var(--color-border-strong)_0_1px,transparent_1px_12px)]"
        />
        <motion.span
          aria-hidden
          className="relative font-display text-4xl font-black text-text-faint"
          animate={reduced ? { opacity: 0.7 } : { opacity: [0.45, 0.9, 0.45] }}
          transition={
            reduced
              ? { duration: 0 }
              : { duration: 2.4, repeat: Infinity, ease: "easeInOut" }
          }
        >
          ?
        </motion.span>
      </div>
      <span className="absolute -bottom-2 -right-2 grid size-7 place-items-center rounded-block border-2 border-card bg-secondary text-text-secondary">
        <Gamepad2 className="size-4" aria-hidden />
      </span>
    </div>
  );
}

// A pending step, not a completed one: a hollow marker, not a green check.
function StepLine({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <Circle className="mt-0.5 size-3.5 shrink-0 text-text-faint" aria-hidden />
      <span>{children}</span>
    </li>
  );
}

/* -------------------------------------------------------------------------- */
/* Act 3: account                                                            */
/* -------------------------------------------------------------------------- */

export function AccountAct({
  handing,
  error,
  mode = "invite",
  minecraftAuthConfigured,
  onBack,
  onHandoff,
}: {
  handing: boolean;
  error: string | null;
  mode?: JoinExperienceMode;
  minecraftAuthConfigured: boolean;
  onBack: () => void;
  onHandoff: () => void;
}) {
  return (
    <div className="flex flex-col gap-3.5">
      <div>
        <h2 className="font-display text-lg font-semibold text-foreground">
          {mode === "claim" ? "Claim your beacon" : "Stamp your pass"}
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          {mode === "claim"
            ? "Sign in with Minecraft to become the first admin."
            : "Sign in with Minecraft to finish this invite."}
        </p>
      </div>

      {error ? <FormError message={error} /> : null}
      {!minecraftAuthConfigured ? (
        <ConfigNotice />
      ) : null}

      <div className="mt-0.5 flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="lg"
          onClick={onBack}
          disabled={handing}
        >
          <ArrowLeft />
          Back
        </Button>
        <Button
          type="button"
          size="lg"
          className="flex-1"
          disabled={handing || !minecraftAuthConfigured}
          onClick={onHandoff}
        >
          {handing ? <Loader2 className="animate-spin" /> : <Gamepad2 />}
          {handing
            ? "Opening Microsoft…"
            : mode === "claim"
              ? "Claim with Minecraft"
              : "Continue with Minecraft"}
        </Button>
      </div>
    </div>
  );
}

function ConfigNotice() {
  return (
    <p className="inline-flex items-start gap-2 rounded-block border border-warning/45 bg-warning/10 px-3 py-2.5 text-sm text-warning">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>
        Minecraft login is unavailable right now.
      </span>
    </p>
  );
}

function FormError({ message }: { message: string }) {
  return (
    <p className="inline-flex items-start gap-2 rounded-block border border-destructive/45 bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{message}</span>
    </p>
  );
}
