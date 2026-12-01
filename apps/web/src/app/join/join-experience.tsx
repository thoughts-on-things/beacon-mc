"use client";

import * as React from "react";
import {
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
} from "motion/react";

import { setSfxMuted, sfx } from "@/lib/sfx";
import type { OnboardingSettings } from "@/lib/onboarding-settings-policy";
import type { OnboardingLive } from "@/lib/onboarding-live";
import {
  type Act,
  clamp,
  EASE_OUT,
  errorLabel,
  type JoinExperienceMode,
  MOTION_KEY,
  MUTE_KEY,
} from "./join-shared";
import {
  Perforation,
  Stepper,
  StubSlice,
  TicketHeader,
  TicketSheen,
  LivePanel,
} from "./join-ticket";
import { AccountAct, IdentityAct, WelcomeAct } from "./join-acts";

interface JoinExperienceProps {
  onboarding: OnboardingSettings;
  versionLabel: string;
  live: OnboardingLive;
  initialError: string | null;
  /**
   * "invite" (default) wires the redeem-invite action; "claim" hands off to
   * `submitAction` so the bootstrap admin-claim flow can reuse the entire
   * ticket UI without forking. The mode is also handed to act content so
   * copy and the submit button can adapt.
   */
  mode?: JoinExperienceMode;
  minecraftAuthConfigured: boolean;
  /** Beacon's own `/auth/atlas/start?flow=...&token=...` URL. The ticket rips,
   *  then the browser navigates here; Beacon redirects on to Atlas. */
  startUrl: string;
}

// The /join onboarding wizard. A 3D "boarding pass" reveals, the visitor
// steps through the invite copy, a verified-Minecraft identity explanation,
// and the Microsoft sign-in handoff. The ticket rips along its perforation
// before the external auth redirect starts.
export function JoinExperience({
  onboarding,
  versionLabel,
  live,
  initialError,
  mode = "invite",
  minecraftAuthConfigured,
  startUrl,
}: JoinExperienceProps) {
  // `reduced` collapses two sources: the OS-level reduce-motion setting and
  // an in-ticket toggle, so a visitor can damp the animation without digging
  // through system preferences.
  const systemReduced = useReducedMotion() ?? false;
  const [motionOff, setMotionOff] = React.useState(false);
  const reduced = systemReduced || motionOff;

  // A bounced-back server validation lands straight on the act that owns the
  // bad field, ticket already open: no replaying the reveal.
  const errorAct: Act = initialError
    ? "account"
    : "ticket";

  const [act, setAct] = React.useState<Act>(errorAct);
  const [muted, setMuted] = React.useState(false);
  // The pass is being presented at the gate and the browser is about to leave
  // for Microsoft. This is an honest "handing off" beat — NOT a redemption.
  // The ticket only ever tears once auth actually succeeds, on /welcome.
  const [handing, setHanding] = React.useState(false);

  // A ref shadow of `handing` so the gyro listener (whose effect closure is
  // stale) can freeze the tilt while the pass is lifting away.
  const handingRef = React.useRef(false);
  // The iOS motion-permission request, armed by the effect and fired by the
  // first deliberate touch on the ticket.
  const requestTiltRef = React.useRef<(() => void) | null>(null);

  // Restore the saved mute preference; default is sound on.
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    let saved = false;
    try {
      saved = window.localStorage.getItem(MUTE_KEY) === "1";
    } catch {
      // localStorage blocked (private mode): fall back to sound on.
    }
    setSfxMuted(saved);
    if (saved) {
      const handle = window.setTimeout(() => setMuted(true), 0);
      return () => window.clearTimeout(handle);
    }
  }, []);

  const toggleMuted = React.useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      setSfxMuted(next);
      window.localStorage.setItem(MUTE_KEY, next ? "1" : "0");
      if (!next) sfx.step();
      return next;
    });
  }, []);

  // Restore the saved reduce-motion preference; default is motion on. The
  // deferred setState (as with the mute restore above) keeps the read off
  // the synchronous render path.
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    let saved = false;
    try {
      saved = window.localStorage.getItem(MOTION_KEY) === "1";
    } catch {
      // localStorage blocked (private mode): fall back to motion on.
    }
    if (saved) {
      const handle = window.setTimeout(() => setMotionOff(true), 0);
      return () => window.clearTimeout(handle);
    }
  }, []);

  const toggleMotion = React.useCallback(() => {
    setMotionOff((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(MOTION_KEY, next ? "1" : "0");
      } catch {
        // localStorage blocked: the choice just won't persist.
      }
      return next;
    });
  }, []);

  // Parallax tilt: the ticket leans a few degrees toward the cursor on
  // desktop, and toward the device's tilt on a phone. Both feed the same
  // springs so the ticket reacts the same way whatever the input.
  const tiltX = useMotionValue(0);
  const tiltY = useMotionValue(0);
  const springX = useSpring(tiltX, { stiffness: 150, damping: 18 });
  const springY = useSpring(tiltY, { stiffness: 150, damping: 18 });

  const handlePointerMove = (e: React.PointerEvent) => {
    if (reduced || handing || e.pointerType !== "mouse") return;
    const r = e.currentTarget.getBoundingClientRect();
    tiltY.set(((e.clientX - r.left) / r.width - 0.5) * 8);
    tiltX.set(-((e.clientY - r.top) / r.height - 0.5) * 8);
  };
  const resetTilt = () => {
    tiltX.set(0);
    tiltY.set(0);
  };

  // Gyroscope parallax: on a phone the ticket leans as the handset tilts,
  // the touch-native counterpart to the desktop hover.
  React.useEffect(() => {
    if (reduced || typeof window === "undefined") return;
    if (!("DeviceOrientationEvent" in window)) return;
    const DOE =
      window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
        requestPermission?: () => Promise<"granted" | "denied" | "default">;
      };

    // The first reading is treated as "flat": calibrating to however the
    // visitor happens to be holding the phone, not to a face-up ideal.
    let base: { beta: number; gamma: number } | null = null;
    let detach: (() => void) | null = null;

    const onOrient = (e: DeviceOrientationEvent) => {
      // Freeze the lean while the pass lifts away so it exits cleanly.
      if (handingRef.current || e.beta == null || e.gamma == null) return;
      base ??= { beta: e.beta, gamma: e.gamma };
      tiltY.set((clamp(e.gamma - base.gamma, -26, 26) / 26) * 10);
      tiltX.set(-(clamp(e.beta - base.beta, -26, 26) / 26) * 10);
    };
    const listen = () => {
      window.addEventListener("deviceorientation", onOrient);
      detach = () => window.removeEventListener("deviceorientation", onOrient);
    };

    if (typeof DOE.requestPermission === "function") {
      // iOS 13+ gates the sensor behind a permission prompt that must fire
      // from a user gesture. Arm it for the first deliberate touch *on the
      // ticket* so the dialog never ambushes a stray scroll or chip tap.
      requestTiltRef.current = () => {
        requestTiltRef.current = null;
        void DOE.requestPermission?.()
          .then((state) => {
            if (state === "granted") listen();
          })
          .catch(() => {
            // Denied or unavailable: the idle float still gives life.
          });
      };
      return () => {
        requestTiltRef.current = null;
        detach?.();
      };
    }

    // Elsewhere the sensor needs no prompt: just attach.
    listen();
    return () => detach?.();
  }, [reduced, tiltX, tiltY]);

  const goIdentity = () => {
    sfx.reveal();
    setAct("identity");
  };
  const goAccount = () => {
    sfx.step();
    setAct("account");
  };
  const goBack = (to: Act) => {
    sfx.back();
    setAct(to);
  };

  // Presenting the pass at the gate: a quick scan sweeps the ticket, it presses
  // then lifts away, and the browser navigates to Beacon's `/auth/atlas/start`,
  // which hands off to the Atlas broker for Minecraft login. This is purely a
  // handoff — no tear, no celebration. Atlas verifies the Minecraft Java profile
  // and returns a signed assertion; Beacon's callback creates/links the profile,
  // mints a session, and only THEN — on /welcome — does the pass actually tear.
  // The short delay just lets the scan read before we leave; it is intentionally
  // far shorter than a full animation so we reach Microsoft promptly.
  const handleHandoff = () => {
    if (handing || !minecraftAuthConfigured) return;
    handingRef.current = true;
    setHanding(true);
    resetTilt();
    sfx.stamp();
    window.setTimeout(
      () => {
        window.location.href = startUrl;
      },
      reduced ? 200 : 850,
    );
  };

  // While handing off, the whole pass presses in then lifts up through the gate
  // and fades — it is leaving with the visitor, not being redeemed here.
  const handoffArticle = !handing
    ? null
    : reduced
      ? { opacity: 0 }
      : {
          scale: [1, 0.975, 1.015],
          y: [0, 0, -14],
          rotateX: [0, 0, -6],
          opacity: [1, 1, 0],
        };
  const handoffTransition = handing
    ? reduced
      ? { duration: 0.2 }
      : { duration: 0.8, times: [0, 0.28, 1], ease: EASE_OUT }
    : undefined;

  return (
    <main className="app-bg grid min-h-dvh place-items-center px-5 py-8 sm:px-6 sm:py-10">
      {/* Idle float: a slow sine bob so the ticket breathes even when
          untouched. Kept OUTSIDE the perspective context as a plain 2D
          wrapper: a second, nested preserve-3d layer in here broke pointer
          hit-testing on the ticket buttons in Safari. */}
      <motion.div
        className="w-full min-w-0 max-w-xl"
        animate={
          reduced || handing
            ? { y: 0, rotateZ: 0 }
            : { y: [0, -7, 0], rotateZ: [-0.5, 0.5, -0.5] }
        }
        transition={
          reduced || handing
            ? { duration: 0.3, ease: EASE_OUT }
            : { duration: 7, repeat: Infinity, ease: "easeInOut" }
        }
      >
        <div
          className="w-full"
          style={{ perspective: reduced ? undefined : "1500px" }}
          onPointerMove={handlePointerMove}
          onPointerLeave={resetTilt}
          onPointerDown={() => requestTiltRef.current?.()}
        >
          <motion.div
            style={{
              rotateX: springX,
              rotateY: springY,
              transformStyle: "preserve-3d",
            }}
          >
            <motion.article
              initial={
                reduced
                  ? false
                  : { rotateY: 100, rotateX: 8, scale: 0.85, opacity: 0, y: 26 }
              }
              animate={
                handing
                  ? handoffArticle ?? undefined
                  : { rotateY: 0, rotateX: 0, scale: 1, opacity: 1, y: 0 }
              }
              transition={
                handing
                  ? handoffTransition
                  : reduced
                    ? { duration: 0 }
                    : { type: "spring", stiffness: 62, damping: 15, mass: 0.9 }
              }
              className="relative overflow-hidden rounded-block shadow-(--shadow-block-md)"
            >
              <TicketSheen reduced={reduced} />

              {/* A light scan sweeps the pass as it is presented at the gate. */}
              {handing && !reduced ? (
                <motion.div
                  aria-hidden
                  initial={{ y: "-120%", opacity: 0 }}
                  animate={{ y: "120%", opacity: [0, 0.9, 0] }}
                  transition={{ duration: 0.65, ease: EASE_OUT }}
                  className="pointer-events-none absolute inset-x-0 z-30 h-12 bg-[linear-gradient(180deg,transparent,color-mix(in_oklab,var(--color-primary)_38%,transparent),transparent)]"
                />
              ) : null}

              {/* TOP HALF: header + live panel. */}
              <div className="relative rounded-t-block border-2 border-b-0 border-border-strong bg-card">
                <div className="flex">
                  <div className="min-w-0 flex-1 px-5 pb-4 pt-5 sm:px-6 sm:pt-6">
                    <TicketHeader
                      eyebrow={onboarding.joinEyebrow}
                      title={onboarding.joinTitle}
                      serverName={onboarding.serverName}
                      reduced={reduced}
                      muted={muted}
                      onToggleMuted={toggleMuted}
                      motionOff={motionOff}
                      onToggleMotion={toggleMotion}
                      mode={mode}
                    />
                    <LivePanel
                      live={live}
                      versionLabel={versionLabel}
                      reduced={reduced}
                    />
                  </div>
                  <StubSlice half="top" serverName={onboarding.serverName} />
                </div>
              </div>

              <Perforation />

              {/* BOTTOM HALF: the step form. */}
              <div className="relative rounded-b-block border-2 border-t-0 border-border-strong bg-card">
                <div className="flex">
                  <div className="min-w-0 flex-1 px-5 pb-5 pt-4 sm:px-6 sm:pb-6">
                    <div className="relative min-h-[12.5rem]">
                      {/* Keyed remount: React swaps the pane and the new one
                        plays its own entry. No AnimatePresence, no stuck
                        exits. */}
                      <motion.div
                        key={act}
                        initial={reduced ? false : { opacity: 0, x: 18 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{
                          duration: reduced ? 0 : 0.3,
                          ease: EASE_OUT,
                        }}
                      >
                        {act === "ticket" ? (
                          <WelcomeAct
                            copy={onboarding.joinCopy}
                            checklist={onboarding.checklist}
                            mode={mode}
                            onContinue={goIdentity}
                          />
                        ) : act === "identity" ? (
                          <IdentityAct
                            reduced={reduced}
                            mode={mode}
                            onBack={() => goBack("ticket")}
                            onConfirm={goAccount}
                          />
                        ) : (
                          <AccountAct
                            handing={handing}
                            mode={mode}
                            minecraftAuthConfigured={minecraftAuthConfigured}
                            error={
                              initialError ? errorLabel(initialError) : null
                            }
                            onBack={() => goBack("identity")}
                            onHandoff={handleHandoff}
                          />
                        )}
                      </motion.div>
                    </div>
                    <Stepper act={act} />
                  </div>
                  <StubSlice half="bottom" serverName={onboarding.serverName} />
                </div>
              </div>
            </motion.article>
          </motion.div>
        </div>
      </motion.div>
    </main>
  );
}
