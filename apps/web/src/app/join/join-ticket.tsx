"use client";

import { motion } from "motion/react";
import {
  Award,
  LogIn,
  LogOut,
  Megaphone,
  Skull,
  Sparkles,
  Volume2,
  VolumeX,
  Zap,
  ZapOff,
} from "lucide-react";

import { skinSrc } from "@/lib/avatar";
import { cn } from "@thoughts-on-things/beacon-ui";
import { PlayerFace } from "@thoughts-on-things/beacon-ui";
import type {
  OnboardingActivityLine,
  OnboardingLive,
} from "@/lib/onboarding-live";
import { Badge } from "@thoughts-on-things/beacon-ui";
import { BeaconMark } from "@/components/beacon-mark";
import { StatusDot } from "@thoughts-on-things/beacon-ui";
import {
  type Act,
  EASE_OUT,
  type JoinExperienceMode,
} from "./join-shared";

/* -------------------------------------------------------------------------- */
/* Header                                                                     */
/* -------------------------------------------------------------------------- */

export function TicketHeader({
  eyebrow,
  title,
  serverName,
  reduced,
  muted,
  onToggleMuted,
  motionOff,
  onToggleMotion,
  mode = "invite",
}: {
  eyebrow: string;
  title: string;
  serverName: string;
  reduced: boolean;
  muted: boolean;
  onToggleMuted: () => void;
  motionOff: boolean;
  onToggleMotion: () => void;
  mode?: JoinExperienceMode;
}) {
  return (
    <header>
      <div className="flex items-start justify-between gap-3">
        <span className="inline-flex items-center gap-1.5 rounded-block border border-primary/40 bg-primary/10 px-2.5 py-1 font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-accent-foreground shadow-(--shadow-block-sm)">
          <BeaconMark size={16} />
          {eyebrow}
        </span>
        <div className="flex flex-col items-end gap-2">
          <motion.span
            initial={reduced ? false : { scale: 0, rotate: -24, opacity: 0 }}
            animate={{ scale: 1, rotate: -8, opacity: 1 }}
            transition={
              reduced
                ? { duration: 0 }
                : { type: "spring", stiffness: 240, damping: 11, delay: 0.65 }
            }
            className="select-none rounded-block border-2 border-primary/55 px-2 py-0.5 font-pixel text-2xs font-bold uppercase tracking-[0.2em] text-primary"
          >
            {mode === "claim" ? "Admin" : "Invite"}
          </motion.span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleMotion}
              aria-label={motionOff ? "Enable animations" : "Reduce animations"}
              aria-pressed={motionOff}
              className="grid size-7 place-items-center rounded-block border border-border text-text-faint transition-colors hover:border-border-strong hover:text-text-secondary"
            >
              {motionOff ? (
                <ZapOff className="size-3.5" aria-hidden />
              ) : (
                <Zap className="size-3.5" aria-hidden />
              )}
            </button>
            <button
              type="button"
              onClick={onToggleMuted}
              aria-label={muted ? "Unmute sounds" : "Mute sounds"}
              aria-pressed={muted}
              className="grid size-7 place-items-center rounded-block border border-border text-text-faint transition-colors hover:border-border-strong hover:text-text-secondary"
            >
              {muted ? (
                <VolumeX className="size-3.5" aria-hidden />
              ) : (
                <Volume2 className="size-3.5" aria-hidden />
              )}
            </button>
          </div>
        </div>
      </div>
      <h1 className="mt-4 font-display text-3xl font-semibold leading-[1.05] text-foreground text-balance sm:text-4xl">
        {title}
      </h1>
      <p className="mt-2 font-pixel text-2xs font-semibold uppercase tracking-[0.2em] text-text-faint">
        {mode === "claim" ? "First-deploy claim" : "Boarding pass"} · {serverName}
      </p>
    </header>
  );
}

/* -------------------------------------------------------------------------- */
/* Live panel                                                                 */
/* -------------------------------------------------------------------------- */

export function LivePanel({
  live,
  versionLabel,
  reduced,
}: {
  live: OnboardingLive;
  versionLabel: string;
  reduced: boolean;
}) {
  const online = live.onlineCount;
  // Staggered fade-up so the live details "populate" after the ticket lands.
  const row = (delay: number) =>
    reduced
      ? {}
      : {
          initial: { opacity: 0, y: 6 },
          animate: { opacity: 1, y: 0 },
          transition: { duration: 0.35, delay, ease: EASE_OUT },
        };
  return (
    <section className="mt-4 rounded-block border border-border bg-muted/40 p-3.5">
      <motion.div
        className="flex items-center justify-between gap-3"
        {...row(0.4)}
      >
        <div className="flex items-center gap-2">
          <StatusDot
            tone={online > 0 ? "online" : "neutral"}
            pulse={online > 0}
            size="sm"
          />
          <span className="font-display text-sm font-semibold text-foreground">
            {online > 0
              ? `${online} playing now`
              : live.available
                ? "Quiet right now"
                : "Server waking up"}
          </span>
        </div>
        {live.online.length > 0 ? <AvatarStrip players={live.online} /> : null}
      </motion.div>

      <motion.div className="mt-2.5 flex flex-wrap gap-1.5" {...row(0.5)}>
        <Badge tone="muted">{versionLabel}</Badge>
        {live.stats.map((stat) => (
          <Badge key={stat.label} tone="muted">
            {stat.value}
          </Badge>
        ))}
      </motion.div>

      {live.recent.length > 0 ? (
        <motion.ul
          className="mt-2.5 flex flex-col gap-1.5 border-t border-border/70 pt-2.5"
          {...row(0.6)}
        >
          {live.recent.slice(0, 2).map((line) => (
            <ActivityRow key={line.id} line={line} />
          ))}
        </motion.ul>
      ) : null}
    </section>
  );
}

function AvatarStrip({ players }: { players: OnboardingLive["online"] }) {
  return (
    <div className="flex -space-x-2">
      {players.slice(0, 5).map((player) => (
        <PlayerFace
          key={player.name}
          src={skinSrc(player.uuid ?? player.name)}
          size={24}
          className="pixelated size-6 rounded-block border border-border-strong bg-muted ring-1 ring-card"
          alt={player.name}
        />
      ))}
    </div>
  );
}

const ACTIVITY_ICON = {
  join: LogIn,
  leave: LogOut,
  death: Skull,
  advancement: Award,
  broadcast: Megaphone,
} as const;

function ActivityRow({ line }: { line: OnboardingActivityLine }) {
  const Icon =
    ACTIVITY_ICON[line.kind as keyof typeof ACTIVITY_ICON] ?? Sparkles;
  return (
    <li className="flex items-center gap-2 text-xs">
      <Icon className="size-3.5 shrink-0 text-text-faint" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-text-secondary">
        {line.text}
      </span>
      <span className="shrink-0 font-pixel text-2xs uppercase tracking-wider text-text-faint">
        {line.ago}
      </span>
    </li>
  );
}

/* -------------------------------------------------------------------------- */
/* Perforation + tear                                                         */
/* -------------------------------------------------------------------------- */

// The tear line between the two halves. In normal flow (h-0) so it sits
// exactly at the seam; `z-10` so the notch holes punch over both halves. The
// pass never rips here — redemption (the actual tear) happens on /welcome once
// auth succeeds — so this is purely the static perforation + notch holes.
export function Perforation() {
  return (
    <div className="relative z-10 h-0">
      <div
        aria-hidden
        className="absolute inset-x-3 top-0 border-t-2 border-dashed border-border-strong"
      />
      <span
        aria-hidden
        className="absolute -left-[9px] -top-[9px] size-[18px] rounded-full bg-background"
      />
      <span
        aria-hidden
        className="absolute -right-[9px] -top-[9px] size-[18px] rounded-full bg-background"
      />
    </div>
  );
}

// One-shot light sweep the moment the ticket lands: the "freshly printed"
// flourish. Skipped entirely under reduced motion.
export function TicketSheen({ reduced }: { reduced: boolean }) {
  if (reduced) return null;
  return (
    <motion.div
      aria-hidden
      initial={{ x: "-130%", opacity: 0 }}
      animate={{ x: "130%", opacity: [0, 0.5, 0] }}
      transition={{ duration: 1.1, delay: 0.5, ease: EASE_OUT }}
      className="pointer-events-none absolute inset-y-0 z-20 w-1/3 -skew-x-12 bg-[linear-gradient(90deg,transparent,rgba(255,255,255,0.14),transparent)]"
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Stub                                                                       */
/* -------------------------------------------------------------------------- */

function Barcode() {
  return (
    <span
      aria-hidden
      className="h-5 w-8 opacity-55 bg-[repeating-linear-gradient(90deg,var(--color-text-faint)_0_1px,transparent_1px_3px,var(--color-text-faint)_3px_4px,transparent_4px_7px)]"
    />
  );
}

// One slice of the tear-off stub. The top and bottom slices stack flush so
// they read as one continuous stub until the ticket rips between them.
export function StubSlice({
  half,
  serverName,
}: {
  half: "top" | "bottom";
  serverName: string;
}) {
  const label = half === "top" ? serverName : "Admit one";
  return (
    <aside className="relative hidden w-16 flex-col items-center justify-center gap-3 border-l-2 border-dashed border-border-strong bg-muted/30 py-5 sm:flex">
      {half === "top" ? <Barcode /> : null}
      <span className="rotate-180 font-pixel text-2xs font-bold uppercase tracking-[0.3em] text-text-faint [writing-mode:vertical-rl]">
        {label}
      </span>
      {half === "bottom" ? <Barcode /> : null}
    </aside>
  );
}

/* -------------------------------------------------------------------------- */
/* Stepper                                                                    */
/* -------------------------------------------------------------------------- */

export function Stepper({ act }: { act: Act }) {
  const order: Act[] = ["ticket", "identity", "account"];
  const index = order.indexOf(act);
  return (
    <div className="mt-4 flex items-center justify-center gap-2" aria-hidden>
      {order.map((step, i) => (
        <span
          key={step}
          className={cn(
            "h-1.5 rounded-block transition-all duration-(--duration-base) ease-(--ease-emphasized)",
            i === index
              ? "w-6 bg-primary"
              : i < index
                ? "w-1.5 bg-primary/60"
                : "w-1.5 bg-border-strong",
          )}
        />
      ))}
    </div>
  );
}
