import Link from "next/link";
import { AlertTriangle, Layers } from "lucide-react";

import type { VerbOutput } from "@beacon/shared/rpc";
import { computeLoadoutDrift } from "@beacon/shared/loadouts";

import { Button } from "@thoughts-on-things/beacon-ui";

// Generic "active loadout has drifted on $aspect" banner. Used at the
// top of /admin/server/mods, /admin/server/worlds, and /admin/server/
// config. Only renders when an active loadout exists AND the aspect
// being shown differs from the loadout's snapshot. Drift detection
// goes through the same `computeLoadoutDrift` the server uses, so the
// banner and the library card never disagree on what changed.

export type LoadoutsListResult = VerbOutput<"loadouts.list">;

type Aspect = "world" | "mods" | "env";

const ASPECT_LABEL: Record<Aspect, { one: string; verb: string }> = {
  world: { one: "world", verb: "world" },
  mods: { one: "mod set", verb: "mods" },
  env: { one: "server config", verb: "config" },
};

export function LoadoutDriftBanner({
  listed,
  aspect,
  readOnly,
}: {
  listed: LoadoutsListResult | null;
  aspect: Aspect;
  readOnly: boolean;
}) {
  if (!listed?.activeLoadoutId) return null;
  const loadout = listed.loadouts.find(
    (l) => l.id === listed.activeLoadoutId,
  );
  if (!loadout) return null;

  const drift = computeLoadoutDrift(loadout, listed.current);
  const drifted =
    aspect === "world"
      ? drift.worldChanged
      : aspect === "mods"
        ? drift.modsChanged
        : drift.envChangedKeys.length > 0;
  if (!drifted) return null;

  const label = ASPECT_LABEL[aspect];

  return (
    <div className="mb-4 flex flex-col gap-3 rounded-block border border-warning/40 bg-warning/8 p-3 shadow-(--shadow-block-sm) sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <span
          className="grid size-8 shrink-0 place-items-center rounded-block border border-warning/40 bg-warning/15 text-warning"
          aria-hidden
        >
          <AlertTriangle className="size-4" />
        </span>
        <div className="min-w-0">
          <div className="font-pixel text-sm uppercase tracking-[0.16em] text-warning">
            {label.one} not applied yet
          </div>
          <p className="mt-0.5 text-sm text-text-secondary">
            The {label.one} declared by the active loadout{" "}
            <span className="font-display text-foreground">
              {loadout.name}
            </span>{" "}
            hasn&apos;t been applied to the running server yet.{" "}
            {readOnly
              ? "Check the active loadout in beacon.yaml and apply the file."
              : "Apply it from the loadouts page, or switch to a different loadout."}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href="/admin/server/loadouts">
            <Layers className="size-4" />
            Open loadouts
          </Link>
        </Button>
      </div>
    </div>
  );
}
