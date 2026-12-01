import type { ActivityEvent } from "@beacon/shared/activity-service";
import {
  advancementLabel,
  lookupMilestone,
  milestoneRank,
  type Milestone,
} from "./advancement-catalog";

// Turns the raw activity stream into a "story" feed of moments. The raw feed
// has one row per event, so a player earning six advancements in a row, or
// three people joining at once, reads as spam. Moments collapse those bursts
// into a single, legible card and let milestones (first diamonds, the dragon,
// elytra) stand out from routine progression.
//
// Pure + isomorphic: the home Live feed and the /today stream are client
// components that re-fetch and re-group on every poll, so this runs in the
// browser. Input is assumed newest-first (as the API returns it) and already
// recipe-filtered.

export type FeedActor = {
  mcUsername: string;
  mcUsernameLower: string;
  mcUuid: string | null;
  isAdmin: boolean;
};

export type FeedAdvancement = {
  key: string;
  label: string;
  milestone: Milestone | null;
};

export type FeedMoment =
  // A celebrated advancement. `others` carries any routine/lesser advancements
  // earned in the same burst so they don't spawn their own rows.
  | {
      kind: "milestone";
      id: string;
      ts: string;
      actor: FeedActor;
      headline: FeedAdvancement;
      others: FeedAdvancement[];
    }
  // A burst of routine advancements by one player.
  | {
      kind: "advancements";
      id: string;
      ts: string;
      actor: FeedActor;
      items: FeedAdvancement[];
    }
  | { kind: "death"; id: string; ts: string; actor: FeedActor; text: string }
  | { kind: "arrival"; id: string; ts: string; actors: FeedActor[] }
  | { kind: "departure"; id: string; ts: string; actors: FeedActor[] }
  | { kind: "broadcast"; id: string; ts: string; text: string };

// Always returns an actor. Unattributed events — `scanAdvancements` inserts
// advancement rows with `mcUsername: null` when a UUID has no presence match
// yet (backfill / first-seen) — render as "A player" with no profile link
// rather than vanishing from the feed.
function actorOf(event: ActivityEvent): FeedActor {
  return {
    mcUsername: event.mcUsername ?? "A player",
    mcUsernameLower: event.mcUsername?.toLowerCase() ?? "",
    mcUuid: event.mcUuid,
    isAdmin: event.actorLink?.role === "admin",
  };
}

// Stable grouping/dedupe key: prefer the username, fall back to the UUID, then
// the event id, so two distinct unattributed players never coalesce.
function actorKey(event: ActivityEvent): string {
  return event.mcUsername?.toLowerCase() || event.mcUuid || event.id;
}

function advancementOf(event: ActivityEvent): FeedAdvancement {
  const key =
    event.payload && typeof event.payload === "object" && "key" in event.payload
      ? String((event.payload as { key: unknown }).key ?? "")
      : "";
  return { key, label: advancementLabel(key), milestone: lookupMilestone(key) };
}

function deathText(event: ActivityEvent): string {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  if (typeof payload.text === "string") return payload.text;
  const name = event.mcUsername ?? "A player";
  const verb = typeof payload.verb === "string" ? payload.verb : "died";
  return `${name} ${verb}`;
}

function broadcastText(event: ActivityEvent): string {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  return typeof payload.text === "string" ? payload.text : "Server broadcast";
}

function flushAdvancements(
  actor: FeedActor,
  run: { event: ActivityEvent; adv: FeedAdvancement }[],
): FeedMoment {
  const headId = run[0]!.event.id;
  const ts = run[0]!.event.ts;
  const advs = run.map((r) => r.adv);
  const milestones = advs.filter((a) => a.milestone);
  if (milestones.length > 0) {
    // Headline = highest-tier milestone; everything else folds into chips.
    const headline = milestones.reduce((best, a) =>
      milestoneRank(a.key) > milestoneRank(best.key) ? a : best,
    );
    const others = advs.filter((a) => a !== headline);
    return { kind: "milestone", id: headId, ts, actor, headline, others };
  }
  return { kind: "advancements", id: headId, ts, actor, items: advs };
}

// Cap on how many actors merge into one arrival/departure moment. Past this we
// flush the full group and start a fresh one, so a bulk reconnect shows capped
// groups in sequence instead of silently dropping the overflow.
const MERGE_CAP = 8;

type ActorRun = { event: ActivityEvent; actors: FeedActor[]; keys: Set<string> };

export function buildMoments(events: ActivityEvent[]): FeedMoment[] {
  const moments: FeedMoment[] = [];

  // Pending runs we coalesce across adjacent events.
  let advRun: {
    key: string;
    actor: FeedActor;
    items: { event: ActivityEvent; adv: FeedAdvancement }[];
  } | null = null;
  let joinRun: ActorRun | null = null;
  let leaveRun: ActorRun | null = null;

  const flushAdv = () => {
    if (advRun && advRun.items.length > 0) {
      moments.push(flushAdvancements(advRun.actor, advRun.items));
    }
    advRun = null;
  };
  const flushJoin = () => {
    if (joinRun) {
      moments.push({
        kind: "arrival",
        id: joinRun.event.id,
        ts: joinRun.event.ts,
        actors: joinRun.actors,
      });
    }
    joinRun = null;
  };
  const flushLeave = () => {
    if (leaveRun) {
      moments.push({
        kind: "departure",
        id: leaveRun.event.id,
        ts: leaveRun.event.ts,
        actors: leaveRun.actors,
      });
    }
    leaveRun = null;
  };
  const flushAll = () => {
    flushAdv();
    flushJoin();
    flushLeave();
  };

  // Add an actor to a join/leave run, flushing first when the run is full so no
  // members are lost; returns the (possibly new) run.
  const extendRun = (run: ActorRun | null, event: ActivityEvent, flush: () => void): ActorRun => {
    const key = actorKey(event);
    if (run && run.actors.length < MERGE_CAP) {
      if (!run.keys.has(key)) {
        run.actors.push(actorOf(event));
        run.keys.add(key);
      }
      return run;
    }
    flush();
    return { event, actors: [actorOf(event)], keys: new Set([key]) };
  };

  for (const event of events) {
    if (event.kind === "advancement") {
      flushJoin();
      flushLeave();
      const key = actorKey(event);
      if (advRun && advRun.key === key) {
        advRun.items.push({ event, adv: advancementOf(event) });
      } else {
        flushAdv();
        advRun = { key, actor: actorOf(event), items: [{ event, adv: advancementOf(event) }] };
      }
      continue;
    }

    if (event.kind === "join") {
      flushAdv();
      flushLeave();
      joinRun = extendRun(joinRun, event, flushJoin);
      continue;
    }

    if (event.kind === "leave") {
      flushAdv();
      flushJoin();
      leaveRun = extendRun(leaveRun, event, flushLeave);
      continue;
    }

    // Anything else breaks all runs and emits its own moment.
    flushAll();

    if (event.kind === "death") {
      moments.push({
        kind: "death",
        id: event.id,
        ts: event.ts,
        actor: actorOf(event),
        text: deathText(event),
      });
    } else if (event.kind === "broadcast") {
      moments.push({ kind: "broadcast", id: event.id, ts: event.ts, text: broadcastText(event) });
    }
  }

  flushAll();
  return moments;
}
