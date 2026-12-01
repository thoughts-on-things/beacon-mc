import "server-only";
import type { ActivityEvent, ActivityKind } from "./activity";
import { getRecentActivity } from "./activity";
import { getServerPresence } from "./presence";
import { getWorldPulse } from "./server-pulse";

// The /join ticket shows a live slice of the server so an invite feels like
// a window into a real, inhabited world. This builds that slice: an online
// roster, a couple of world stats, and a short humanized activity feed.
// Pulled server-side on the (force-dynamic) join page: no public endpoint,
// so it's only ever rendered for a holder of a valid invite code.

export type OnboardingOnlinePlayer = {
  name: string;
  uuid: string | null;
};

export type OnboardingStat = {
  label: string;
  value: string;
};

export type OnboardingActivityLine = {
  id: string;
  kind: ActivityKind;
  text: string;
  ago: string;
};

export type OnboardingLive = {
  available: boolean;
  onlineCount: number;
  online: OnboardingOnlinePlayer[];
  stats: OnboardingStat[];
  recent: OnboardingActivityLine[];
};

const ONLINE_CAP = 6;
const RECENT_CAP = 4;

export async function getOnboardingLive(): Promise<OnboardingLive> {
  const [presence, pulse] = await Promise.all([
    getServerPresence(),
    getWorldPulse(),
  ]);

  const online: OnboardingOnlinePlayer[] = presence.online
    .slice(0, ONLINE_CAP)
    .map((p) => ({ name: p.mcUsername, uuid: p.mcUuid }));

  const stats: OnboardingStat[] = [];
  if (pulse.available && pulse.dayNumber != null) {
    stats.push({ label: "World age", value: `Day ${pulse.dayNumber}` });
  }
  if (pulse.available && pulse.tps?.m1 != null) {
    stats.push({ label: "Tick rate", value: `${pulse.tps.m1.toFixed(1)} TPS` });
  }

  const recent = getRecentActivity(RECENT_CAP)
    .slice(0, RECENT_CAP)
    .map(toActivityLine);

  return {
    available: presence.source !== "unavailable",
    onlineCount: presence.online.length,
    online,
    stats,
    recent,
  };
}

function toActivityLine(event: ActivityEvent): OnboardingActivityLine {
  return {
    id: event.id,
    kind: event.kind,
    text: humanizeActivity(event),
    ago: relativeTime(event.ts),
  };
}

function humanizeActivity(event: ActivityEvent): string {
  const who = event.mcUsername ?? "Someone";
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  switch (event.kind) {
    case "join":
      return `${who} joined the world`;
    case "leave":
      return `${who} logged off`;
    case "death":
      return typeof payload.text === "string" ? payload.text : `${who} died`;
    case "advancement":
      return `${who} earned ${humanizeAdvancement(payload.key)}`;
    case "broadcast":
      return typeof payload.text === "string"
        ? payload.text
        : "Server broadcast";
    default:
      return `${who} did something`;
  }
}

function humanizeAdvancement(key: unknown): string {
  if (typeof key !== "string") return "an advancement";
  const segment = key.split("/").pop() ?? key;
  const title = segment
    .replace(/^minecraft:/, "")
    .split("_")
    .filter(Boolean)
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(" ");
  return title ? `“${title}”` : "an advancement";
}

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "just now";
  const diffMs = Date.now() - then;
  if (diffMs < 60_000) return "just now";
  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}
