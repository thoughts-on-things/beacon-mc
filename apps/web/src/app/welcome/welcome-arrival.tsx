"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { motion, useReducedMotion } from "motion/react";
import { ArrowRight, Clock, ShieldCheck } from "lucide-react";

import { Button, MinecraftHead } from "@thoughts-on-things/beacon-ui";
import { skinSrc } from "@/lib/avatar";
import { setSfxMuted, sfx } from "@/lib/sfx";
import { EASE_OUT, MOTION_KEY, MUTE_KEY } from "../join/join-shared";
import { dismissWelcome } from "./actions";

type ArrivalStatus = "approved" | "pending";

interface WelcomeArrivalProps {
  name: string;
  /** Username or UUID for the skin lookup; null falls back to a default head. */
  skinSeed: string | null;
  status: ArrivalStatus;
  /** Where to forward once the climax settles. */
  dest: string;
  serverName: string;
}

// Radial paper-burst: bits fling outward from the pass as the stamp lands, then
// arc out and fade. Trajectories fixed once at module load so render is pure.
const BURST = Array.from({ length: 26 }, (_, i) => {
  const angle = (i / 26) * Math.PI * 2;
  const dist = 130 + ((i * 53) % 150);
  return {
    id: i,
    dx: Math.cos(angle) * dist,
    dy: Math.sin(angle) * dist,
    size: 3 + ((i * 7) % 5),
    spin: (i % 2 === 0 ? 1 : -1) * (220 + ((i * 37) % 360)),
    delay: (i % 6) * 0.012,
    tone:
      i % 3 === 0
        ? "bg-primary"
        : i % 3 === 1
          ? "bg-text-secondary"
          : "bg-border-strong",
  };
});

/**
 * The "ticket redeemed" arrival. The boarding pass the visitor presented at the
 * gate finally pays off here — it is stamped REDEEMED, the player's real head
 * develops into the pass photo (the payoff to the "?" placeholder on the /join
 * identity step), and the pass settles on the viewer's true status. `approved`
 * auto-forwards after a beat; `pending` waits on the visitor.
 */
export function WelcomeArrival({
  name,
  skinSeed,
  status,
  dest,
  serverName,
}: WelcomeArrivalProps) {
  const router = useRouter();
  const systemReduced = useReducedMotion() ?? false;
  const [reduced, setReduced] = React.useState(systemReduced);
  const [phase, setPhase] = React.useState<"stamp" | "reveal">("stamp");

  React.useEffect(() => {
    // Restore carried-over sound/motion preferences.
    let storedMute = false;
    let storedMotion = false;
    try {
      storedMute = window.localStorage.getItem(MUTE_KEY) === "1";
      storedMotion = window.localStorage.getItem(MOTION_KEY) === "1";
    } catch {
      // localStorage blocked: fall back to sound + motion on.
    }
    setSfxMuted(storedMute);
    const lowMotion = systemReduced || storedMotion;

    // Burn the one-time marker so this can never replay.
    void dismissWelcome();

    const timers: number[] = [];
    // Deferred so the stored-preference read stays off the synchronous effect
    // path (same pattern as the /join restore effects).
    timers.push(window.setTimeout(() => setReduced(lowMotion), 0));

    const land = () => {
      setPhase("reveal");
      if (status === "approved") sfx.fanfare();
      else sfx.match();
    };

    if (lowMotion) {
      land();
      if (status === "approved") {
        timers.push(window.setTimeout(() => router.replace(dest), 1800));
      }
    } else {
      timers.push(window.setTimeout(() => sfx.tear(), 120));
      timers.push(window.setTimeout(() => sfx.stamp(), 380));
      timers.push(window.setTimeout(land, 1200));
      if (status === "approved") {
        timers.push(window.setTimeout(() => router.replace(dest), 3900));
      }
    }
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [systemReduced, status, dest, router]);

  return (
    <main className="app-bg relative grid min-h-dvh place-items-center overflow-hidden px-5 py-10">
      {/* Soft backdrop glow that blooms as the pass is redeemed. */}
      <motion.div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10"
        initial={reduced ? false : { opacity: 0 }}
        animate={{ opacity: phase === "reveal" ? 1 : 0.4 }}
        transition={{ duration: 0.8, ease: EASE_OUT }}
        style={{
          background:
            "radial-gradient(60% 50% at 50% 42%, color-mix(in oklab, var(--color-primary) 16%, transparent), transparent 70%)",
        }}
      />

      <div
        className="w-full max-w-md"
        style={{ perspective: reduced ? undefined : "1400px" }}
      >
        <WelcomePass
          reduced={reduced}
          phase={phase}
          status={status}
          name={name}
          skinSeed={skinSeed}
          serverName={serverName}
          onForward={() => router.replace(dest)}
        />
      </div>
    </main>
  );
}

/* -------------------------------------------------------------------------- */
/* The pass                                                                   */
/* -------------------------------------------------------------------------- */

function WelcomePass({
  reduced,
  phase,
  status,
  name,
  skinSeed,
  serverName,
  onForward,
}: {
  reduced: boolean;
  phase: "stamp" | "reveal";
  status: ArrivalStatus;
  name: string;
  skinSeed: string | null;
  serverName: string;
  onForward: () => void;
}) {
  const approved = status === "approved";
  const revealed = phase === "reveal";

  // Reveal content (status pill, copy, CTA) stays mounted so the pass height is
  // stable while the stamp sits over the whole card; it just fades up on reveal.
  const revealIn = reduced
    ? { initial: false as const, animate: { opacity: 1, y: 0 } }
    : {
        initial: { opacity: 0, y: 8 },
        animate: { opacity: revealed ? 1 : 0, y: revealed ? 0 : 8 },
        transition: { duration: 0.4, ease: EASE_OUT },
      };

  return (
    <motion.article
      initial={
        reduced ? false : { rotateX: 10, scale: 0.9, opacity: 0, y: 24 }
      }
      animate={{ rotateX: 0, scale: 1, opacity: 1, y: 0 }}
      transition={
        reduced
          ? { duration: 0 }
          : { type: "spring", stiffness: 90, damping: 15, mass: 0.9 }
      }
      className="relative overflow-hidden rounded-block border-2 border-border-strong bg-card shadow-(--shadow-block-md)"
      style={{ transformStyle: reduced ? undefined : "preserve-3d" }}
    >
      <div className="flex">
        {/* MAIN: photo + passenger details. */}
        <div className="min-w-0 flex-1 p-5 sm:p-6">
          <p className="font-pixel text-2xs font-bold uppercase tracking-[0.28em] text-text-faint">
            Boarding pass · {serverName}
          </p>

          <div className="mt-4 flex items-center gap-4">
            <PassPhoto
              reduced={reduced}
              revealed={revealed}
              approved={approved}
              skinSeed={skinSeed}
              name={name}
            />
            <div className="min-w-0 flex-1">
              <p className="font-pixel text-2xs font-semibold uppercase tracking-[0.2em] text-text-faint">
                Passenger
              </p>
              <p className="mt-0.5 truncate font-display text-2xl font-semibold text-foreground">
                {name}
              </p>
              <motion.div className="mt-2" {...revealIn}>
                <StatusPill approved={approved} />
              </motion.div>
            </div>
          </div>

          {/* Tear seam → barcode → status copy → CTA. */}
          <div className="relative my-4 h-0">
            <div
              aria-hidden
              className="absolute inset-x-0 top-0 border-t-2 border-dashed border-border-strong"
            />
          </div>

          <motion.div className="flex flex-col gap-3" {...revealIn}>
            <p className="text-sm leading-relaxed text-muted-foreground text-pretty">
              {approved
                ? `Your pass is stamped. ${serverName} is ready for you.`
                : "Your identity's verified and your seat is reserved. An admin will wave you through shortly."}
            </p>
            <Button type="button" size="lg" className="w-full" onClick={onForward}>
              {approved ? `Enter ${serverName}` : "See what's next"}
              <ArrowRight />
            </Button>
            {approved ? (
              <p className="text-center font-pixel text-2xs uppercase tracking-[0.2em] text-text-faint">
                Taking you in…
              </p>
            ) : null}
          </motion.div>
        </div>

        {/* STUB: vertical "admit one" + barcode, like the /join ticket. */}
        <aside className="relative hidden w-14 flex-col items-center justify-between gap-3 border-l-2 border-dashed border-border-strong bg-muted/30 py-5 sm:flex">
          <span
            aria-hidden
            className="h-5 w-7 opacity-55 bg-[repeating-linear-gradient(90deg,var(--color-text-faint)_0_1px,transparent_1px_3px,var(--color-text-faint)_3px_4px,transparent_4px_7px)]"
          />
          <span className="rotate-180 font-pixel text-2xs font-bold uppercase tracking-[0.3em] text-text-faint [writing-mode:vertical-rl]">
            Admit one
          </span>
          <span
            aria-hidden
            className="h-5 w-7 opacity-55 bg-[repeating-linear-gradient(90deg,var(--color-text-faint)_0_1px,transparent_1px_3px,var(--color-text-faint)_3px_4px,transparent_4px_7px)]"
          />
        </aside>
      </div>

      {/* Notch holes where the stub perforation meets the card edges. */}
      <span
        aria-hidden
        className="absolute -top-[9px] right-[3.1rem] hidden size-[18px] rounded-full bg-background sm:block"
      />
      <span
        aria-hidden
        className="absolute -bottom-[9px] right-[3.1rem] hidden size-[18px] rounded-full bg-background sm:block"
      />

      {/* Paper burst as the stamp lands. */}
      {!reduced && phase === "stamp" ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 grid place-items-center"
        >
          {BURST.map((b) => (
            <motion.span
              key={b.id}
              initial={{ x: 0, y: 0, rotate: 0, opacity: 1 }}
              animate={{ x: b.dx, y: b.dy, rotate: b.spin, opacity: [1, 1, 0] }}
              transition={{
                duration: 1.1,
                delay: 0.34 + b.delay,
                times: [0, 0.2, 1],
                ease: EASE_OUT,
              }}
              style={{ width: b.size, height: b.size }}
              className={`absolute rounded-[1px] ${b.tone}`}
            />
          ))}
        </div>
      ) : null}

      {/* REDEEMED stamp: slams across the pass, then fades as the photo develops. */}
      <motion.div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-30 grid place-items-center"
        initial={reduced ? false : { scale: 2.4, opacity: 0, rotate: -22 }}
        animate={
          phase === "stamp"
            ? { scale: 1, opacity: 1, rotate: -9 }
            : { scale: 1.12, opacity: 0, rotate: -9 }
        }
        transition={
          reduced
            ? { duration: 0 }
            : phase === "stamp"
              ? { type: "spring", stiffness: 380, damping: 13, delay: 0.32 }
              : { duration: 0.4, ease: EASE_OUT }
        }
      >
        <span className="select-none rounded-block border-[3px] border-primary/80 px-5 py-1.5 font-pixel text-3xl font-black uppercase tracking-[0.18em] text-primary/90 shadow-(--shadow-block-glow)">
          Redeemed
        </span>
      </motion.div>
    </motion.article>
  );
}

/* -------------------------------------------------------------------------- */
/* Pass photo: the head develops out of the "?" frame                         */
/* -------------------------------------------------------------------------- */

function PassPhoto({
  reduced,
  revealed,
  approved,
  skinSeed,
  name,
}: {
  reduced: boolean;
  revealed: boolean;
  approved: boolean;
  skinSeed: string | null;
  name: string;
}) {
  return (
    <div className="relative size-[88px] shrink-0">
      <div className="relative grid size-[88px] place-items-center overflow-hidden rounded-block border-2 border-primary/55 bg-muted p-1.5">
        {/* The real head, developing in. */}
        <motion.div
          initial={reduced ? false : { opacity: 0, scale: 0.7 }}
          animate={{ opacity: revealed ? 1 : 0, scale: revealed ? 1 : 0.7 }}
          transition={
            reduced
              ? { duration: 0 }
              : { type: "spring", stiffness: 220, damping: 15 }
          }
        >
          <MinecraftHead
            src={skinSrc(skinSeed ?? "Steve")}
            size={72}
            interactive={!reduced && revealed}
            alt={`${name}'s Minecraft head`}
          />
        </motion.div>

        {/* The "?" placeholder from the /join identity step, fading out. */}
        <motion.div
          aria-hidden
          className="absolute inset-0 grid place-items-center"
          initial={false}
          animate={{ opacity: revealed ? 0 : 1 }}
          transition={{ duration: 0.3, ease: EASE_OUT }}
        >
          <span className="absolute inset-0 opacity-30 bg-[repeating-linear-gradient(0deg,var(--color-border-strong)_0_1px,transparent_1px_11px),repeating-linear-gradient(90deg,var(--color-border-strong)_0_1px,transparent_1px_11px)]" />
          <span className="relative font-display text-3xl font-black text-text-faint">
            ?
          </span>
        </motion.div>
      </div>

      {/* Status seal on the photo corner. */}
      <motion.span
        initial={reduced ? false : { scale: 0 }}
        animate={{ scale: revealed ? 1 : 0 }}
        transition={{ type: "spring", stiffness: 320, damping: 12 }}
        className={`absolute -bottom-2 -right-2 grid size-7 place-items-center rounded-block border-2 border-card ${
          approved
            ? "bg-primary text-primary-foreground"
            : "bg-warning text-warning-foreground"
        }`}
      >
        {approved ? (
          <ShieldCheck className="size-4" aria-hidden />
        ) : (
          <Clock className="size-4" aria-hidden />
        )}
      </motion.span>
    </div>
  );
}

function StatusPill({ approved }: { approved: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-block border px-2.5 py-1 font-pixel text-2xs font-semibold uppercase tracking-[0.18em] shadow-(--shadow-block-sm) ${
        approved
          ? "border-primary/45 bg-primary/10 text-accent-foreground"
          : "border-warning/45 bg-warning/10 text-warning"
      }`}
    >
      {approved ? "Admitted" : "Seat held"}
    </span>
  );
}
