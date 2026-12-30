"use client";

import * as React from "react";
import Link from "next/link";
import {
  Boxes,
  CheckCircle2,
  CircleDot,
  Eye,
  Globe2,
  Package,
  Pencil,
  Server,
  ShieldAlert,
  Sliders,
  Triangle,
} from "lucide-react";

import { getLoaderByType } from "@beacon/shared/server-loader";

import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

import {
  ApplyLoadoutButton,
  DriftBreakdown,
  UpdateFromCurrentButton,
} from "./loadout-row";
import { resolveLoaderChange } from "./loader-change";
import {
  computeLoadoutDrift,
  modSummary,
  type LoadoutSummary,
  type LoadoutsListResult,
} from "./types";

// The reframed Loadouts surface leads with this: the active loadout, presented
// as the server's *live configuration* rather than one row among equals. It's
// the home for "what is my server running" — loader/version/world/mods/env at a
// glance, the apply/drift state, and the jump into the full editor. Everything
// that used to live on the standalone Config screen is reached from here.
export function ActiveLoadoutCard({
  loadout,
  current,
  readOnly,
  outOfBand,
  runningLoaderId,
}: {
  loadout: LoadoutSummary;
  current: LoadoutsListResult["current"];
  /** The container was changed outside Beacon (computeOutOfBandEnvDrift). */
  readOnly: boolean;
  outOfBand: boolean;
  runningLoaderId: string;
}) {
  const ActionIcon = readOnly ? Eye : Pencil;
  const drift = computeLoadoutDrift(loadout, current);
  const inSync = drift.inSync && !outOfBand;
  const loader = loadout.env.TYPE ? getLoaderByType(loadout.env.TYPE) : null;
  const mcVersion = (loadout.env.VERSION ?? "").trim();
  const mods = modSummary(loadout);
  const envCount = Object.keys(loadout.env).length;
  const loaderChange = resolveLoaderChange(runningLoaderId, loadout.env);

  return (
    <Card className="relative border-primary/60 ring-1 ring-primary/40">
      <span
        aria-hidden
        className="absolute left-0 top-6 h-12 w-1 rounded-r-block bg-primary shadow-(--shadow-block-glow)"
      />
      <CardHeader>
        <div className="font-pixel text-2xs uppercase tracking-[0.18em] text-primary">
          Live server configuration
        </div>
        <CardTitle className="flex flex-wrap items-center gap-2 text-xl">
          <Server className="size-5 text-text-faint" aria-hidden />
          {loadout.name}
          <Badge tone="success" size="sm" className="inline-flex items-center gap-1">
            <CircleDot className="size-3" aria-hidden /> Running
          </Badge>
          {!drift.inSync ? (
            <Badge tone="warning" size="sm" className="inline-flex items-center gap-1">
              <Triangle className="size-3 fill-current" aria-hidden /> Not applied
            </Badge>
          ) : null}
          {outOfBand ? (
            <Badge tone="warning" size="sm" className="inline-flex items-center gap-1">
              <ShieldAlert className="size-3" aria-hidden /> Changed externally
            </Badge>
          ) : null}
          {inSync ? (
            <Badge tone="muted" size="sm" className="inline-flex items-center gap-1">
              <CheckCircle2 className="size-3" aria-hidden /> In sync
            </Badge>
          ) : null}
        </CardTitle>
        {loadout.description ? (
          <p className="text-sm text-text-secondary">{loadout.description}</p>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        <SummaryGrid
          items={[
            {
              icon: Boxes,
              label: "Loader",
              value: loader ? loader.label : loadout.env.TYPE || "—",
              mono: !loader,
            },
            {
              icon: Sliders,
              label: "Minecraft",
              value: mcVersion || "—",
              mono: true,
            },
            { icon: Globe2, label: "World", value: loadout.worldName, mono: true },
            {
              icon: Package,
              label: "Mods",
              value: `${mods.count}${mods.unpinned ? ` · ${mods.unpinned} unpinned` : ""}`,
            },
            {
              icon: Sliders,
              label: "Env overrides",
              value: String(envCount),
            },
            {
              icon: Package,
              label: "Client pack",
              value: loadout.clientMods.length
                ? `${loadout.clientMods.length} mod${loadout.clientMods.length === 1 ? "" : "s"}${loadout.shared ? " · shared" : ""}`
                : "—",
            },
          ]}
        />

        {!drift.inSync ? <DriftBreakdown drift={drift} /> : null}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button asChild variant="primary" size="sm">
            <Link href={`/admin/server/loadouts/${loadout.id}`}>
              <ActionIcon className="size-4" aria-hidden />
              {readOnly ? "View configuration" : "Edit configuration"}
            </Link>
          </Button>
          {!readOnly && !inSync ? (
            <>
              <ApplyLoadoutButton name={loadout.name} loaderChange={loaderChange} />
              <UpdateFromCurrentButton id={loadout.id} />
            </>
          ) : null}
        </div>
        {!readOnly && !inSync ? (
          <p className="text-xs text-text-faint">
            Apply pushes this loadout to the running server (backup-gated
            recreate). Import live changes pulls the server&apos;s current state
            back into the loadout — e.g. after a snapshot restore.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function SummaryGrid({
  items,
}: {
  items: {
    icon: React.ComponentType<{ className?: string }>;
    label: string;
    value: string;
    mono?: boolean;
  }[];
}) {
  return (
    <div className="overflow-hidden rounded-block border border-border-strong bg-border-strong shadow-(--shadow-block-md)">
      <dl className="grid grid-cols-2 gap-px sm:grid-cols-3">
        {items.map(({ icon: Icon, label, value, mono }) => (
          <div key={label} className="bg-card px-3 py-2.5">
            <dt className="inline-flex items-center gap-1.5 text-2xs uppercase tracking-[0.14em] text-text-faint">
              <Icon className="size-3.5" aria-hidden />
              {label}
            </dt>
            <dd
              className={cn(
                "mt-1 truncate text-sm text-foreground",
                mono && "font-mono text-xs",
              )}
              title={value}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
