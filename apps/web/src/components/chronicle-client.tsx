"use client";

import * as React from "react";
import { Download, Image as ImageIcon, Share2 } from "lucide-react";
import { Button, cn } from "@thoughts-on-things/beacon-ui";

export function ChronicleMapImage({ className }: { className?: string }) {
  const [available, setAvailable] = React.useState(true);
  // The 404 for a world with no render yet can land before hydration attaches
  // `onError`, leaving a broken image (and its alt text) on the card; check
  // the element's settled state when it mounts as well.
  const checkSettled = React.useCallback((img: HTMLImageElement | null) => {
    if (img?.complete && img.naturalWidth === 0) setAvailable(false);
  }, []);
  if (!available) return null;
  return (
    // A private, same-origin Vantage tile. next/image cannot optimize an auth-
    // gated route and would only add another cache layer here.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={checkSettled}
      src="/api/chronicle/map"
      alt="A rendered view of the world near spawn"
      className={cn("h-full w-full object-cover pixelated", className)}
      onError={() => setAvailable(false)}
    />
  );
}

export function ShareChronicleButton({ weekStart }: { weekStart: string }) {
  const [state, setState] = React.useState<"idle" | "working" | "shared" | "saved">("idle");

  async function share() {
    setState("working");
    try {
      const response = await fetch(`/api/chronicle/card/${weekStart}`);
      if (!response.ok) throw new Error("card unavailable");
      const blob = await response.blob();
      const file = new File([blob], `beacon-chronicle-${weekStart}.png`, {
        type: "image/png",
      });
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: "This week in our world",
          text: "A week from our Minecraft world, remembered by Beacon.",
        });
        setState("shared");
        return;
      }
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = file.name;
      anchor.click();
      URL.revokeObjectURL(href);
      setState("saved");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        setState("idle");
      } else {
        setState("idle");
      }
    }
  }

  return (
    <Button variant="secondary" size="sm" onClick={share} disabled={state === "working"}>
      {state === "saved" ? <Download aria-hidden /> : state === "shared" ? <Share2 aria-hidden /> : <ImageIcon aria-hidden />}
      {state === "working"
        ? "Making card…"
        : state === "shared"
          ? "Shared"
          : state === "saved"
            ? "Card saved"
            : "Share this week"}
    </Button>
  );
}
