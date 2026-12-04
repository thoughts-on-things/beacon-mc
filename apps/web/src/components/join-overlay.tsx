"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Cable, Package, Sparkles } from "lucide-react";

import { JoinInstructions } from "./join-instructions";
import type { JoinInstructionsModel } from "@/lib/join-access-policy";
import type { ClientPackSummary } from "@/lib/client-pack";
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
import { StatusDot } from "@thoughts-on-things/beacon-ui";

// Bumped to v2 when the overlay started leading with the client-mods step,
// so existing players re-see onboarding once with the mod path included.
const SEEN_KEY = "mc:join-overlay-seen-v2";

interface Props {
  joinModel: JoinInstructionsModel;
  clientPack?: ClientPackSummary | null;
}

export function JoinOverlay({ joinModel, clientPack }: Props) {
  const [open, setOpen] = React.useState(false);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    let seen = false;
    try {
      seen = Boolean(window.localStorage.getItem(SEEN_KEY));
    } catch {
      // localStorage blocked (private mode); we'll just re-prompt next visit.
    }
    if (!seen) {
      const handle = window.setTimeout(() => setOpen(true), 0);
      return () => window.clearTimeout(handle);
    }
  }, []);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      try {
        window.localStorage.setItem(SEEN_KEY, "1");
      } catch {
        /* ignore */
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm">
          <Cable />
          Connect
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <span className="inline-flex items-center gap-2 self-start rounded-block border border-primary/40 bg-primary/10 px-2.5 py-1 font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-accent-foreground shadow-(--shadow-block-sm)">
            <StatusDot tone="online" pulse size="xs" />
            You&apos;re in
          </span>
          <DialogTitle className="mt-2">Hop on whenever.</DialogTitle>
          <DialogDescription>
            {clientPack
              ? "Two steps: grab the mods this server needs, then connect."
              : "Use the launcher to connect: copy the address and you’re ready."}
          </DialogDescription>
        </DialogHeader>
        {clientPack ? (
          <div className="mt-2 rounded-block border border-primary/40 bg-primary/[0.06] p-4">
            <div className="flex items-center gap-2">
              <Package className="size-4 text-primary" aria-hidden />
              <span className="font-pixel text-2xs font-semibold uppercase tracking-[0.16em] text-text-secondary">
                Step 1 · Get the mods
              </span>
            </div>
            <p className="mt-1.5 text-sm leading-relaxed text-text-secondary">
              This server runs{" "}
              <span className="text-foreground">{clientPack.name}</span>:{" "}
              {clientPack.modCount} mod
              {clientPack.modCount === 1 ? "" : "s"} for{" "}
              {clientPack.loaderLabel} {clientPack.mcVersion}. One click in any
              launcher.
            </p>
            <Button asChild size="sm" className="mt-3">
              <Link
                href={clientPack.installHref}
                onClick={() => handleOpenChange(false)}
              >
                Set up your client
                <ArrowRight className="size-4" aria-hidden />
              </Link>
            </Button>
          </div>
        ) : null}
        <div className="mt-2">
          {clientPack ? (
            <p className="mb-2 font-pixel text-2xs font-semibold uppercase tracking-[0.16em] text-text-secondary">
              Step 2 · Connect
            </p>
          ) : null}
          <JoinInstructions model={joinModel} />
        </div>
        <DialogFooter>
          <Button variant="primary" size="sm" onClick={() => handleOpenChange(false)}>
            <Sparkles />
            Let&apos;s go
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
