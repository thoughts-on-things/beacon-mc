"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, ChevronUp, Info, Package, X } from "lucide-react";

import { JoinInstructions } from "./join-instructions";
import { usePoll } from "@/lib/use-poll";
import type { JoinInstructionsModel } from "@/lib/join-access-policy";
import type { ClientPackSummary } from "@/lib/client-pack";
import {
  PENDING_CARD_DISMISS_MAX_AGE,
  PENDING_CARD_DISMISSED_COOKIE,
} from "@/lib/pending-preferences";
import { BrandMark } from "@/components/brand-mark";
import { Button } from "@thoughts-on-things/beacon-ui";
import { StatusDot } from "@thoughts-on-things/beacon-ui";

interface Props {
  greetingName: string;
  joinModel: JoinInstructionsModel;
  clientPack: ClientPackSummary | null;
  initialCardDismissed: boolean;
  signOutAction: (formData: FormData) => Promise<void>;
}

const POLL_INTERVAL_MS = 4000;

// Cinematic pending state with an ambient world backdrop.
// on top. Polls /api/me/status so the moment the admin approves, we slip
// straight to /map without a refresh.
export function PendingCanvas({
  greetingName,
  joinModel,
  clientPack,
  initialCardDismissed,
  signOutAction,
}: Props) {
  const [cardDismissed, setCardDismissed] =
    React.useState(initialCardDismissed);
  const [detailsOpen, setDetailsOpen] = React.useState(false);
  const [approved, setApproved] = React.useState(false);
  const router = useRouter();

  usePoll(
    async () => {
      try {
        const res = await fetch("/api/me/status", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { status?: string };
        if (data.status === "approved") {
          // Stop polling and replace /pending in history: it only redirects
          // an approved player away again.
          setApproved(true);
          router.replace("/map");
        }
      } catch {
        // Swallow: try again next tick.
      }
    },
    POLL_INTERVAL_MS,
    { enabled: !approved },
  );

  const dismissCard = () => {
    setCardDismissed(true);
    document.cookie = `${PENDING_CARD_DISMISSED_COOKIE}=1; path=/; max-age=${PENDING_CARD_DISMISS_MAX_AGE}`;
  };

  const showCard = () => {
    setCardDismissed(false);
    setDetailsOpen(true);
    document.cookie = `${PENDING_CARD_DISMISSED_COOKIE}=; path=/; max-age=0`;
  };

  return (
    <div className="relative h-dvh overflow-hidden bg-background text-foreground">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,rgba(16,15,12,0.45)_0%,rgba(16,15,12,0.82)_55%,rgba(16,15,12,0.97)_100%)]"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 h-1/3 bg-[radial-gradient(60%_140%_at_50%_120%,rgba(70,201,122,0.18),transparent_70%)]"
      />

      <header className="relative z-10 flex items-center justify-between px-4 py-4 sm:px-6 sm:py-5">
        <BrandMark badge="pending" />
        <form action={signOutAction}>
          <Button type="submit" variant="ghost" size="sm">
            Sign out
          </Button>
        </form>
      </header>

      {cardDismissed ? (
        <PendingStatusDock
          greetingName={greetingName}
          onShowDetails={showCard}
        />
      ) : (
        <main className="relative z-10 flex min-h-[calc(100dvh-5rem)] items-end px-3 pb-4 sm:grid sm:place-items-center sm:px-4 sm:pb-8">
          <article className="relative max-h-[72dvh] w-full max-w-xl animate-fade-in-scale overflow-y-auto rounded-block border-2 border-border-strong bg-card/90 p-4 shadow-(--shadow-block-md) before:pointer-events-none before:absolute before:inset-0 before:rounded-block before:shadow-(--shadow-bevel) sm:max-h-none sm:overflow-visible sm:bg-card/85 sm:p-8">
            <button
              type="button"
              aria-label="Dismiss"
              onClick={dismissCard}
              className="absolute right-2 top-2 z-10 grid size-8 place-items-center rounded-block text-text-faint transition-colors hover:bg-secondary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-4" aria-hidden />
            </button>

            <div className="relative inline-flex items-center gap-2 rounded-block border border-warning/45 bg-warning/10 px-2.5 py-1 font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-warning shadow-(--shadow-block-sm)">
              <StatusDot tone="warning" pulse size="xs" />
              On the list
            </div>

            <h1 className="relative mt-4 pr-8 font-display text-2xl font-semibold leading-[1.05] text-foreground text-balance sm:text-4xl">
              Welcome, {greetingName}.
            </h1>
            <p className="relative mt-2 text-sm leading-relaxed text-muted-foreground text-pretty">
              You&apos;re looking at the world. Once the admin gives the nod,
              this view becomes your dashboard and you can hop on.
            </p>

            <div className="relative mt-4 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                aria-expanded={detailsOpen}
                aria-controls="pending-server-details"
                onClick={() => setDetailsOpen((open) => !open)}
                className="sm:hidden"
              >
                {detailsOpen ? "Hide details" : "Server details"}
                {detailsOpen ? (
                  <ChevronUp className="size-4" aria-hidden />
                ) : (
                  <ChevronDown className="size-4" aria-hidden />
                )}
              </Button>
              <p className="font-pixel text-2xs uppercase tracking-[0.18em] text-text-faint">
                Approval lands instantly: no refresh needed.
              </p>
            </div>

            <div
              id="pending-server-details"
              className={detailsOpen ? "relative mt-5" : "relative mt-5 hidden sm:block"}
            >
              <JoinInstructions model={joinModel} />
              {clientPack ? <ModSetupTeaser pack={clientPack} /> : null}
            </div>
          </article>
        </main>
      )}
    </div>
  );
}

function PendingStatusDock({
  greetingName,
  onShowDetails,
}: {
  greetingName: string;
  onShowDetails: () => void;
}) {
  return (
    <div className="fixed inset-x-3 bottom-4 z-20 rounded-block border-2 border-border-strong bg-card/90 p-3 shadow-(--shadow-block-md) backdrop-blur-sm before:pointer-events-none before:absolute before:inset-0 before:rounded-block before:shadow-(--shadow-bevel) sm:left-1/2 sm:right-auto sm:w-[min(28rem,calc(100%-2rem))] sm:-translate-x-1/2">
      <div className="relative flex min-w-0 items-center gap-3">
        <StatusDot tone="warning" pulse size="sm" />
        <div className="min-w-0 flex-1">
          <p className="font-pixel text-xs font-semibold uppercase tracking-[0.16em] text-warning">
            On the list
          </p>
          <p className="truncate text-sm text-muted-foreground">
            Waiting for approval as {greetingName}.
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onShowDetails}
          className="shrink-0"
        >
          Details
          <Info className="size-4" aria-hidden />
        </Button>
      </div>
    </div>
  );
}

// Onboarding preview of the client install flow. Pending users can't reach
// the gated `/install-guide` yet, so this is informational only: no link.
function ModSetupTeaser({ pack }: { pack: ClientPackSummary }) {
  const steps = [
    "Download a one-click mod pack from your dashboard.",
    "Import the .mrpack into any launcher: or install the mods by hand.",
    "Launch and hop on.",
  ];
  return (
    <section className="relative mt-4 rounded-block border border-border bg-muted/40 p-4">
      <div className="flex items-center gap-2">
        <Package className="size-4 text-primary" aria-hidden />
        <h2 className="font-pixel text-xs font-semibold uppercase tracking-[0.16em] text-text-secondary">
          Mod setup: after approval
        </h2>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
        This server runs{" "}
        <span className="text-text-secondary">{pack.name}</span>:{" "}
        {pack.modCount} mod{pack.modCount === 1 ? "" : "s"} for{" "}
        {pack.loaderLabel} {pack.mcVersion}. You&apos;ll grab them from your
        dashboard the moment you&apos;re approved.
      </p>
      <ol className="mt-2.5 flex flex-col gap-1.5">
        {steps.map((step, idx) => (
          <li key={step} className="flex gap-2.5">
            <span className="grid size-5 shrink-0 place-items-center rounded-block border border-primary/40 bg-primary/10 font-display text-2xs font-semibold tabular-nums text-accent-foreground">
              {idx + 1}
            </span>
            <span className="text-xs leading-relaxed text-muted-foreground">
              {step}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
