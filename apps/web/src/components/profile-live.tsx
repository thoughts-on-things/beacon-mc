"use client";

import * as React from "react";
import { Activity, Compass, Heart, Sparkles, Utensils } from "lucide-react";

import { usePoll } from "@/lib/use-poll";
import type { PresencePlayer, ServerPresence } from "@/lib/presence";
import { formatDimension, formatHalves } from "@/lib/vitals-format";
import { SegmentBar } from "@thoughts-on-things/beacon-ui";
import { StatusDot } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";

const POLL_MS = 12_000;

type Props = {
  mcUsernameLower: string;
  initial: ServerPresence;
};

type Found = { player: PresencePlayer; online: boolean };

function findPlayer(
  presence: ServerPresence,
  lower: string,
): Found | null {
  const online = presence.online.find(
    (p) => p.mcUsername.toLowerCase() === lower,
  );
  if (online) return { player: online, online: true };
  const recent = presence.recent.find(
    (p) => p.mcUsername.toLowerCase() === lower,
  );
  if (recent) return { player: recent, online: false };
  return null;
}

// Profile "Live status" card: the one genuinely live surface on an
// otherwise server-rendered profile. Polls the shared /api/live endpoint
// and renders this player's current online state and, while they're
// online, their server-sampled vitals (health / hunger / XP / dimension).
// Degrades to an explicit offline / unavailable state: never invents
// numbers when presence is unreachable or vitals weren't sampled.
export function ProfileLiveCard({ mcUsernameLower, initial }: Props) {
  const [presence, setPresence] = React.useState<ServerPresence>(initial);
  const [stale, setStale] = React.useState(false);

  usePoll(async () => {
    try {
      const res = await fetch("/api/live", { cache: "no-store" });
      if (!res.ok) {
        setStale(true);
        return;
      }
      const body = (await res.json()) as { presence: ServerPresence };
      setPresence(body.presence);
      setStale(false);
    } catch {
      setStale(true);
    }
  }, POLL_MS);

  const unreachable = presence.source === "unavailable" || stale;
  const found = findPlayer(presence, mcUsernameLower);
  const online = found?.online ?? false;
  const vitals = found?.player.vitals ?? null;

  return (
    <Card className="mt-4 sm:mt-5" aria-live="polite">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Activity aria-hidden className="size-4 text-text-faint" />
          Live status
          <StatusDot
            tone={online ? "online" : unreachable ? "neutral" : "offline"}
            pulse={online}
            size="xs"
          />
        </CardTitle>
        <CardDescription>
          {online
            ? "In-world health, hunger, and XP, sampled live while this player is on the server."
            : "Updates the moment this player joins or leaves the server."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {unreachable ? (
          <p className="rounded-block border border-dashed border-border-strong bg-muted/20 px-4 py-6 text-center text-sm text-text-faint">
            Live status is unavailable: the server is not responding right
            now. It returns once the server is back online.
          </p>
        ) : !online ? (
          <div className="flex items-center gap-2.5 rounded-block border border-border-strong bg-muted/20 px-4 py-4 text-sm text-text-secondary">
            <StatusDot tone="offline" size="xs" />
            <span>
              Currently offline. Vitals appear here while this player is in
              the world.
            </span>
          </div>
        ) : vitals ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 font-pixel text-xs font-semibold uppercase tracking-[0.14em] text-success">
                <StatusDot tone="online" pulse size="xs" />
                Online now
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 text-xs text-text-faint">
                <Compass aria-hidden className="size-3.5" />
                {formatDimension(vitals.dimension)}
              </span>
            </div>
            <VitalRow
              icon={
                <Heart
                  aria-hidden
                  className="size-3.5 text-mc-redstone"
                />
              }
              label="Health"
              bar={
                <SegmentBar
                  value={vitals.health}
                  tone="health"
                  title={`Health ${formatHalves(vitals.health)} / 10`}
                />
              }
              value={`${formatHalves(vitals.health)} / 10`}
            />
            <VitalRow
              icon={
                <Utensils
                  aria-hidden
                  className="size-3.5 text-mc-dirt"
                />
              }
              label="Hunger"
              bar={
                <SegmentBar
                  value={vitals.food}
                  tone="hunger"
                  title={`Hunger ${formatHalves(vitals.food)} / 10`}
                />
              }
              value={`${formatHalves(vitals.food)} / 10`}
            />
            <VitalRow
              icon={
                <Sparkles
                  aria-hidden
                  className="size-3.5 text-mc-xp"
                />
              }
              label="Experience"
              bar={
                <SegmentBar
                  value={vitals.xpProgress}
                  max={1}
                  segments={20}
                  tone="xp"
                  title={`${Math.round(vitals.xpProgress * 100)}% to level ${
                    vitals.xpLevel + 1
                  }`}
                />
              }
              value={`Lv. ${vitals.xpLevel} · ${Math.round(
                vitals.xpProgress * 100,
              )}%`}
            />
          </div>
        ) : (
          <div className="flex items-center gap-2.5 rounded-block border border-border-strong bg-muted/20 px-4 py-4 text-sm text-text-secondary">
            <StatusDot tone="online" pulse size="xs" />
            <span>
              Online now: in-world vitals were not reported for this sample.
            </span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function VitalRow({
  icon,
  label,
  bar,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  bar: React.ReactNode;
  value: string;
}) {
  return (
    <div className="flex items-center gap-3">
      <div className="flex w-24 shrink-0 items-center gap-1.5 font-pixel text-2xs font-semibold uppercase tracking-[0.14em] text-text-faint">
        {icon}
        {label}
      </div>
      <div className="min-w-0 flex-1">{bar}</div>
      <div className="shrink-0 font-display text-xs font-semibold tabular-nums text-foreground">
        {value}
      </div>
    </div>
  );
}
