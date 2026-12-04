"use client";

import * as React from "react";
import { AlertCircle, Check, Layers, Loader2, ShieldCheck } from "lucide-react";

import { saveCapture, type CaptureConfig } from "@/lib/actions/snapshot-capture";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Switch,
} from "@thoughts-on-things/beacon-ui";

const SAVE_DEBOUNCE_MS = 400;

type SaveStatus = "idle" | "saving" | "saved" | "error";

// What a snapshot captures. The one knob is "skip regenerable caches" — the
// large, non-save artifacts mods like Distant Horizons write beside the world.
// The catalog (`rules`) is passed from the server so this stays a thin client.
export function CaptureCard({
  capture: initial,
  rules,
}: {
  capture: CaptureConfig;
  rules: { id: string; label: string; description: string }[];
}) {
  const [skip, setSkip] = React.useState(initial.skipRegenerableCaches);
  const [status, setStatus] = React.useState<SaveStatus>("idle");
  const [error, setError] = React.useState<string | null>(null);
  const firstRender = React.useRef(true);

  React.useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    setStatus("saving");
    const timer = setTimeout(() => {
      void (async () => {
        const res = await saveCapture({ skipRegenerableCaches: skip });
        if (res.ok) {
          setStatus("saved");
          setError(null);
        } else {
          setStatus("error");
          setError(res.error);
        }
      })();
    }, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [skip]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="inline-flex items-center gap-2">
          <Layers className="size-4 text-text-faint" /> Snapshot contents
        </CardTitle>
        <CardDescription>
          Mods like Distant Horizons write gigabytes of regenerable cache beside
          your world. Skipping it keeps snapshots small and offsite copies cheap
          — your world, players, and configs are always captured in full.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-start justify-between gap-3 rounded-block border border-border/60 bg-muted/30 px-3 py-2.5">
          <div>
            <p className="text-sm font-medium text-text-secondary">
              Skip regenerable caches
            </p>
            <p className="text-xs text-text-faint">
              These rebuild themselves from the live world, so a restore is still
              complete — it just re-derives the cache on next load.
            </p>
          </div>
          <Switch
            checked={skip}
            onCheckedChange={setSkip}
            aria-label="Skip regenerable caches"
          />
        </div>

        {skip ? (
          <ul className="space-y-px overflow-hidden rounded-block border border-border-strong bg-border-strong">
            {rules.map((rule) => (
              <li key={rule.id} className="bg-card px-3 py-2.5">
                <p className="text-sm font-medium text-text-secondary">
                  {rule.label}
                </p>
                <p className="text-xs text-text-faint">{rule.description}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="inline-flex items-start gap-1.5 rounded-block border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-text-secondary">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-warning" />
            Snapshots will capture caches byte-for-byte. Expect much larger
            snapshots and offsite uploads on servers running mods like Distant
            Horizons.
          </p>
        )}

        <div className="flex items-center justify-between gap-3">
          <p className="inline-flex items-center gap-1.5 text-xs text-text-faint">
            <ShieldCheck className="size-3.5 text-success" />
            Never excludes real save data — region, player, scoreboard, and map
            files are protected.
          </p>
          {status === "saving" ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-text-faint">
              <Loader2 className="size-3.5 animate-(--animate-block-spin)" />
              Saving...
            </span>
          ) : status === "saved" ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-success">
              <Check className="size-3.5" />
              Saved
            </span>
          ) : status === "error" ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-destructive">
              <AlertCircle className="size-3.5 shrink-0" />
              {error ?? "Could not save."}
            </span>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
