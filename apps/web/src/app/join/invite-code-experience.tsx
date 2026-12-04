"use client";

import * as React from "react";
import {
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
} from "motion/react";
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Gamepad2,
  KeyRound,
  Loader2,
  LockKeyhole,
  Map as MapIcon,
  TriangleAlert,
  Users,
} from "lucide-react";

import { setSfxMuted, sfx } from "@/lib/sfx";
import type { OnboardingSettings } from "@/lib/onboarding-settings-policy";
import {
  formatInviteCode,
  INVITE_CODE_LENGTH,
  normalizeInviteCode,
} from "@/lib/invite-code-format";
import { Badge, Button, Input, StatusDot } from "@thoughts-on-things/beacon-ui";
import { clamp, EASE_OUT, MOTION_KEY, MUTE_KEY } from "./join-shared";
import {
  Perforation,
  StubSlice,
  TicketHeader,
  TicketSheen,
} from "./join-ticket";

export type InviteCodePrivacyKind = "locked" | "map" | "roster" | "activity";

export interface InviteCodeDetails {
  serverName: string;
  description: string;
  rules: string[];
  facts: Array<{ label: string; value: string }>;
  privacy: Array<{
    kind: InviteCodePrivacyKind;
    label: string;
    value: string;
  }>;
  openAccess: boolean;
}

interface InviteCodeExperienceProps {
  onboarding: OnboardingSettings;
  details: InviteCodeDetails;
  initialCode: string;
  error: string | null;
}

const PRIVACY_ICONS = {
  locked: LockKeyhole,
  map: MapIcon,
  roster: Users,
  activity: Activity,
} satisfies Record<InviteCodePrivacyKind, React.ComponentType<{ className?: string }>>;

export function InviteCodeExperience({
  onboarding,
  details,
  initialCode,
  error,
}: InviteCodeExperienceProps) {
  const systemReduced = useReducedMotion() ?? false;
  const [motionOff, setMotionOff] = React.useState(false);
  const reduced = systemReduced || motionOff;
  const [muted, setMuted] = React.useState(false);
  const [code, setCode] = React.useState(() => formatTypedCode(initialCode));
  const [scanning, setScanning] = React.useState(false);
  const scanningRef = React.useRef(false);
  const requestTiltRef = React.useRef<(() => void) | null>(null);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    let saved = false;
    try {
      saved = window.localStorage.getItem(MUTE_KEY) === "1";
    } catch {
      // localStorage blocked: keep sound on for this visit.
    }
    setSfxMuted(saved);
    if (saved) {
      const handle = window.setTimeout(() => setMuted(true), 0);
      return () => window.clearTimeout(handle);
    }
  }, []);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    let saved = false;
    try {
      saved = window.localStorage.getItem(MOTION_KEY) === "1";
    } catch {
      // localStorage blocked: keep motion on for this visit.
    }
    if (saved) {
      const handle = window.setTimeout(() => setMotionOff(true), 0);
      return () => window.clearTimeout(handle);
    }
  }, []);

  const toggleMuted = React.useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      setSfxMuted(next);
      try {
        window.localStorage.setItem(MUTE_KEY, next ? "1" : "0");
      } catch {
        // Preference just won't persist.
      }
      if (!next) sfx.step();
      return next;
    });
  }, []);

  const toggleMotion = React.useCallback(() => {
    setMotionOff((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(MOTION_KEY, next ? "1" : "0");
      } catch {
        // Preference just won't persist.
      }
      return next;
    });
  }, []);

  const tiltX = useMotionValue(0);
  const tiltY = useMotionValue(0);
  const springX = useSpring(tiltX, { stiffness: 150, damping: 18 });
  const springY = useSpring(tiltY, { stiffness: 150, damping: 18 });

  const resetTilt = React.useCallback(() => {
    tiltX.set(0);
    tiltY.set(0);
  }, [tiltX, tiltY]);

  const handlePointerMove = (e: React.PointerEvent) => {
    if (reduced || scanning || e.pointerType !== "mouse") return;
    const r = e.currentTarget.getBoundingClientRect();
    tiltY.set(((e.clientX - r.left) / r.width - 0.5) * 8);
    tiltX.set(-((e.clientY - r.top) / r.height - 0.5) * 8);
  };

  React.useEffect(() => {
    if (reduced || typeof window === "undefined") return;
    if (!("DeviceOrientationEvent" in window)) return;
    const DOE =
      window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
        requestPermission?: () => Promise<"granted" | "denied" | "default">;
      };

    let base: { beta: number; gamma: number } | null = null;
    let detach: (() => void) | null = null;

    const onOrient = (e: DeviceOrientationEvent) => {
      if (scanningRef.current || e.beta == null || e.gamma == null) return;
      base ??= { beta: e.beta, gamma: e.gamma };
      tiltY.set((clamp(e.gamma - base.gamma, -26, 26) / 26) * 10);
      tiltX.set(-(clamp(e.beta - base.beta, -26, 26) / 26) * 10);
    };

    const listen = () => {
      window.addEventListener("deviceorientation", onOrient);
      detach = () => window.removeEventListener("deviceorientation", onOrient);
    };

    if (typeof DOE.requestPermission === "function") {
      requestTiltRef.current = () => {
        requestTiltRef.current = null;
        void DOE.requestPermission?.()
          .then((state) => {
            if (state === "granted") listen();
          })
          .catch(() => {
            // Denied or unavailable: the idle float still carries the surface.
          });
      };
      return () => {
        requestTiltRef.current = null;
        detach?.();
      };
    }

    listen();
    return () => detach?.();
  }, [reduced, tiltX, tiltY]);

  const navigateWithScan = React.useCallback(
    (href: string) => {
      if (scanningRef.current) return;
      scanningRef.current = true;
      setScanning(true);
      resetTilt();
      sfx.stamp();
      window.setTimeout(
        () => {
          window.location.href = href;
        },
        reduced ? 120 : 520,
      );
    },
    [reduced, resetTilt],
  );

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const normalized = normalizeInviteCode(code);
    if (!normalized) return;
    navigateWithScan(`/join?code=${encodeURIComponent(normalized)}`);
  };

  const ticketSettings = {
    ...onboarding,
    serverName: details.serverName,
    joinEyebrow: details.openAccess ? "Open access" : "Invite code",
    joinTitle: `Join ${details.serverName}`,
  };

  const scanningArticle = !scanning
    ? undefined
    : reduced
      ? { opacity: 0.92 }
      : {
          scale: [1, 0.985, 1.01],
          y: [0, 0, -8],
          rotateX: [0, 0, -4],
        };

  return (
    <main className="app-bg grid min-h-dvh place-items-center px-5 py-8 sm:px-6 sm:py-10">
      <motion.div
        className="w-full min-w-0 max-w-xl"
        animate={
          reduced || scanning
            ? { y: 0, rotateZ: 0 }
            : { y: [0, -7, 0], rotateZ: [-0.5, 0.5, -0.5] }
        }
        transition={
          reduced || scanning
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
                scanning ? scanningArticle : { rotateY: 0, rotateX: 0, scale: 1, opacity: 1, y: 0 }
              }
              transition={
                scanning
                  ? reduced
                    ? { duration: 0.12 }
                    : { duration: 0.5, times: [0, 0.3, 1], ease: EASE_OUT }
                  : reduced
                    ? { duration: 0 }
                    : { type: "spring", stiffness: 62, damping: 15, mass: 0.9 }
              }
              className="relative overflow-hidden rounded-block shadow-(--shadow-block-md)"
            >
              <TicketSheen reduced={reduced} />
              {scanning && !reduced ? (
                <motion.div
                  aria-hidden
                  initial={{ y: "-120%", opacity: 0 }}
                  animate={{ y: "120%", opacity: [0, 0.9, 0] }}
                  transition={{ duration: 0.45, ease: EASE_OUT }}
                  className="pointer-events-none absolute inset-x-0 z-30 h-12 bg-[linear-gradient(180deg,transparent,color-mix(in_oklab,var(--color-primary)_38%,transparent),transparent)]"
                />
              ) : null}

              <div className="relative rounded-t-block border-2 border-b-0 border-border-strong bg-card">
                <div className="flex">
                  <div className="min-w-0 flex-1 px-5 pb-4 pt-5 sm:px-6 sm:pt-6">
                    <TicketHeader
                      eyebrow={ticketSettings.joinEyebrow}
                      title={ticketSettings.joinTitle}
                      serverName={ticketSettings.serverName}
                      reduced={reduced}
                      muted={muted}
                      onToggleMuted={toggleMuted}
                      motionOff={motionOff}
                      onToggleMotion={toggleMotion}
                      mode="invite"
                    />
                    <PublicInvitePanel details={details} reduced={reduced} />
                  </div>
                  <StubSlice half="top" serverName={ticketSettings.serverName} />
                </div>
              </div>

              <Perforation />

              <div className="relative rounded-b-block border-2 border-t-0 border-border-strong bg-card">
                <div className="flex">
                  <div className="min-w-0 flex-1 px-5 pb-5 pt-4 sm:px-6 sm:pb-6">
                    <motion.div
                      initial={reduced ? false : { opacity: 0, x: 18 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ duration: reduced ? 0 : 0.3, ease: EASE_OUT }}
                    >
                      {details.openAccess ? (
                        <OpenAccessAct
                          scanning={scanning}
                          onContinue={() =>
                            navigateWithScan("/auth/atlas/start?flow=public-join")
                          }
                        />
                      ) : (
                        <CodeEntryAct
                          code={code}
                          error={error}
                          scanning={scanning}
                          onCodeChange={setCode}
                          onSubmit={handleSubmit}
                        />
                      )}
                    </motion.div>
                    <PrivacyRows privacy={details.privacy} />
                  </div>
                  <StubSlice half="bottom" serverName={ticketSettings.serverName} />
                </div>
              </div>
            </motion.article>
          </motion.div>
        </div>
      </motion.div>
    </main>
  );
}

function PublicInvitePanel({
  details,
  reduced,
}: {
  details: InviteCodeDetails;
  reduced: boolean;
}) {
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
      <motion.div className="flex items-start gap-2" {...row(0.4)}>
        <StatusDot tone={details.openAccess ? "online" : "neutral"} size="sm" />
        <p className="min-w-0 flex-1 text-sm leading-relaxed text-muted-foreground text-pretty">
          {details.description}
        </p>
      </motion.div>

      <motion.div className="mt-2.5 flex flex-wrap gap-1.5" {...row(0.5)}>
        {details.facts.map((fact) => (
          <Badge key={fact.label} tone="muted">
            {fact.label}: {fact.value}
          </Badge>
        ))}
      </motion.div>

      {details.rules.length > 0 ? (
        <motion.ul
          className="mt-2.5 flex flex-col gap-1.5 border-t border-border/70 pt-2.5"
          {...row(0.6)}
        >
          {details.rules.slice(0, 2).map((rule) => (
            <li key={rule} className="flex items-start gap-2 text-xs">
              <CheckCircle2
                className="mt-0.5 size-3.5 shrink-0 text-primary"
                aria-hidden
              />
              <span className="leading-relaxed text-text-muted">{rule}</span>
            </li>
          ))}
        </motion.ul>
      ) : null}
    </section>
  );
}

function CodeEntryAct({
  code,
  error,
  scanning,
  onCodeChange,
  onSubmit,
}: {
  code: string;
  error: string | null;
  scanning: boolean;
  onCodeChange: (code: string) => void;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form action="/join" method="get" className="flex flex-col gap-3.5" onSubmit={onSubmit}>
      <div>
        <h2 className="font-display text-lg font-semibold text-foreground">
          Stamp your code
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          Type the short code from the server admin.
        </p>
      </div>

      <label className="sr-only" htmlFor="invite-code">
        Invite code
      </label>
      <Input
        id="invite-code"
        name="code"
        value={code}
        required
        autoComplete="one-time-code"
        autoCapitalize="characters"
        spellCheck={false}
        inputMode="text"
        maxLength={24}
        placeholder="K7M-4Q9P"
        onChange={(event) => onCodeChange(formatTypedCode(event.currentTarget.value))}
        className="h-14 text-center font-mono text-xl font-semibold uppercase tracking-widest"
      />

      {error ? <FormError message={error} /> : null}

      <Button type="submit" size="lg" disabled={scanning}>
        {scanning ? <Loader2 className="animate-spin" /> : <KeyRound />}
        {scanning ? "Checking code…" : "Continue"}
        {!scanning ? <ArrowRight /> : null}
      </Button>

      <Button asChild variant="ghost" size="lg">
        <a href="/sign-in">
          <Gamepad2 className="opacity-80" />
          Already a member?
        </a>
      </Button>
    </form>
  );
}

function OpenAccessAct({
  scanning,
  onContinue,
}: {
  scanning: boolean;
  onContinue: () => void;
}) {
  return (
    <div className="flex flex-col gap-3.5">
      <div>
        <h2 className="font-display text-lg font-semibold text-foreground">
          Open door
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          Sign in with Minecraft to join this public Atlas listing.
        </p>
      </div>
      <Button type="button" size="lg" disabled={scanning} onClick={onContinue}>
        {scanning ? <Loader2 className="animate-spin" /> : <Gamepad2 />}
        {scanning ? "Opening Atlas…" : "Continue with Minecraft"}
        {!scanning ? <ArrowRight /> : null}
      </Button>
      <Button asChild variant="ghost" size="lg">
        <a href="/sign-in">
          <Gamepad2 className="opacity-80" />
          Already a member?
        </a>
      </Button>
    </div>
  );
}

function PrivacyRows({
  privacy,
}: {
  privacy: InviteCodeDetails["privacy"];
}) {
  return (
    <div className="mt-5 grid gap-2 border-t border-border pt-4">
      {privacy.map((item) => {
        const Icon = PRIVACY_ICONS[item.kind];
        return (
          <div key={item.label} className="flex items-center justify-between gap-3 text-xs">
            <span className="inline-flex items-center gap-2 text-text-muted">
              <Icon className="size-3.5 text-text-faint" aria-hidden />
              {item.label}
            </span>
            <span className="font-pixel text-2xs uppercase tracking-wider text-text-faint">
              {item.value}
            </span>
          </div>
        );
      })}
    </div>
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

function formatTypedCode(value: string): string {
  const normalized = normalizeInviteCode(value);
  if (normalized.length <= INVITE_CODE_LENGTH) {
    return formatInviteCode(normalized);
  }
  return normalized;
}
