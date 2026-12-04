"use client";

import * as React from "react";
import { Gamepad2 } from "lucide-react";
import { Button } from "@thoughts-on-things/beacon-ui";

export function MinecraftAuthButton({
  startUrl,
  label = "Continue with Minecraft",
  className,
  disabled = false,
}: {
  /** Beacon's own `/auth/atlas/start?flow=...` URL. Navigating here sets the
   *  login cookie and redirects on to Atlas — Beacon never touches Microsoft. */
  startUrl: string;
  label?: string;
  className?: string;
  disabled?: boolean;
}) {
  const [pending, setPending] = React.useState(false);

  // Mobile browsers restore this page from the back/forward cache when the
  // player comes Back from Atlas or Microsoft, with React state intact. Without
  // this the button would stay disabled on "Opening…" and the page would be a
  // dead end.
  React.useEffect(() => {
    const reset = (e: PageTransitionEvent) => {
      if (e.persisted) setPending(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  return (
    <Button
      type="button"
      size="lg"
      className={className}
      disabled={disabled || pending}
      onClick={() => {
        setPending(true);
        window.location.href = startUrl;
      }}
    >
      <Gamepad2 />
      {pending ? "Opening Minecraft login..." : label}
    </Button>
  );
}
