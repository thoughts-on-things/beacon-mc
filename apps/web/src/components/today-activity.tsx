"use client";

import { useCallback, useRef, useState } from "react";
import {
  Activity,
  ChevronDown,
  Megaphone,
  Skull,
  Sparkles,
  Users,
  type LucideIcon,
} from "lucide-react";

import type {
  ActivityCursor,
  ActivityEvent,
  ActivityPage,
} from "@beacon/shared/activity-service";
import type { ActivityKind } from "@beacon/shared/db";
import { cn } from "@thoughts-on-things/beacon-ui";
import { MomentList } from "@/components/moment-list";
import { usePoll } from "@/lib/use-poll";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { EmptyState, Skeleton, StatusDot } from "@thoughts-on-things/beacon-ui";
import { Tabs, TabsList, TabsTrigger } from "@thoughts-on-things/beacon-ui";

type FilterDef = {
  value: string;
  label: string;
  Icon: LucideIcon;
  kinds: readonly ActivityKind[] | undefined;
  empty: string;
};

const FILTERS: readonly FilterDef[] = [
  {
    value: "all",
    label: "All",
    Icon: Activity,
    kinds: undefined,
    empty: "No activity recorded yet.",
  },
  {
    value: "players",
    label: "Players",
    Icon: Users,
    kinds: ["join", "leave"],
    empty: "No joins or leaves recorded yet.",
  },
  {
    value: "deaths",
    label: "Deaths",
    Icon: Skull,
    kinds: ["death"],
    empty: "No deaths recorded yet.",
  },
  {
    value: "advancements",
    label: "Advancements",
    Icon: Sparkles,
    kinds: ["advancement"],
    empty: "No advancements earned yet.",
  },
  {
    value: "broadcasts",
    label: "Broadcasts",
    Icon: Megaphone,
    kinds: ["broadcast"],
    empty: "No server broadcasts yet.",
  },
];

const POLL_MS = 25_000;

function filterFor(value: string): FilterDef {
  return FILTERS.find((f) => f.value === value) ?? FILTERS[0]!;
}

function buildQuery(
  kinds: readonly ActivityKind[] | undefined,
  before: ActivityCursor | null,
): string {
  const params = new URLSearchParams();
  if (kinds && kinds.length > 0) params.set("kinds", kinds.join(","));
  if (before) {
    params.set("beforeTs", before.ts);
    params.set("beforeId", before.id);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

/**
 * Full-page server activity stream for `/today`. Filterable by event
 * kind and paginated with "Load older". The newest page auto-refreshes
 * every 25s while the viewer is on it; paging into history pauses the
 * refresh so loaded rows don't shift underfoot. The header dot is driven
 * by real poll health: it is not a hard-coded "live" affordance.
 */
export function TodayActivity({ initialPage }: { initialPage: ActivityPage }) {
  const [filter, setFilter] = useState("all");
  const [events, setEvents] = useState<ActivityEvent[]>(initialPage.events);
  const [cursor, setCursor] = useState<ActivityCursor | null>(
    initialPage.nextCursor,
  );
  const [pagedBack, setPagedBack] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pollHealthy, setPollHealthy] = useState(true);

  // Guards against stale responses when the filter changes mid-flight.
  const reqSeq = useRef(0);

  const fetchPage = useCallback(
    async (
      kinds: readonly ActivityKind[] | undefined,
      before: ActivityCursor | null,
      signal?: AbortSignal,
    ): Promise<ActivityPage> => {
      const res = await fetch(`/api/activity${buildQuery(kinds, before)}`, {
        signal,
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`activity fetch failed: ${res.status}`);
      return (await res.json()) as ActivityPage;
    },
    [],
  );

  const selectFilter = useCallback(
    (value: string) => {
      if (value === filter) return;
      setFilter(value);
      setPagedBack(false);
      setLoading(true);
      const seq = ++reqSeq.current;
      const def = filterFor(value);
      fetchPage(def.kinds, null)
        .then((page) => {
          if (seq !== reqSeq.current) return;
          setEvents(page.events);
          setCursor(page.nextCursor);
          setPollHealthy(true);
        })
        .catch(() => {
          if (seq !== reqSeq.current) return;
          setPollHealthy(false);
        })
        .finally(() => {
          if (seq === reqSeq.current) setLoading(false);
        });
    },
    [filter, fetchPage],
  );

  const loadOlder = useCallback(() => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    setPagedBack(true);
    const def = filterFor(filter);
    fetchPage(def.kinds, cursor)
      .then((page) => {
        setEvents((prev) => [...prev, ...page.events]);
        setCursor(page.nextCursor);
        setPollHealthy(true);
      })
      .catch(() => setPollHealthy(false))
      .finally(() => setLoadingMore(false));
  }, [cursor, filter, loadingMore, fetchPage]);

  // Auto-refresh the newest page. Pauses while the viewer has paged into
  // history so older rows stay put, and (via usePoll) while the tab is
  // backgrounded.
  usePoll(
    () => {
      const def = filterFor(filter);
      const seq = reqSeq.current;
      fetchPage(def.kinds, null)
        .then((page) => {
          if (seq !== reqSeq.current) return;
          setEvents(page.events);
          setCursor(page.nextCursor);
          setPollHealthy(true);
        })
        .catch(() => setPollHealthy(false));
    },
    POLL_MS,
    { enabled: !pagedBack },
  );

  const def = filterFor(filter);
  const live = !pagedBack && pollHealthy;

  return (
    <Card>
      <CardHeader>
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2">
              <Activity aria-hidden className="size-4 text-text-faint" />
              Server activity
              <StatusDot
                tone={live ? "online" : pollHealthy ? "neutral" : "warning"}
                pulse={live}
                size="xs"
              />
            </CardTitle>
            <CardDescription>
              {pagedBack
                ? "Browsing history: auto-refresh paused."
                : "The story of the server — milestones, deaths, and arrivals, newest first."}
            </CardDescription>
          </div>
          {/* One scrollable row on phones instead of wrapping to two. */}
          <Tabs
            value={filter}
            onValueChange={selectFilter}
            className="min-w-0 max-w-full"
          >
            <TabsList className="no-scrollbar max-w-full justify-start overflow-x-auto">
              {FILTERS.map((f) => (
                <TabsTrigger key={f.value} value={f.value}>
                  <f.Icon aria-hidden />
                  {f.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
      </CardHeader>
      <CardContent aria-busy={loading || undefined}>
        {events.length === 0 && loading ? (
          <MomentSkeleton />
        ) : events.length === 0 ? (
          <EmptyState icon={<def.Icon aria-hidden />} title={def.empty} />
        ) : (
          <div className={cn("transition-opacity", loading && "opacity-50")}>
            <MomentList events={events} />
          </div>
        )}

        {cursor ? (
          <div className="mt-3 flex justify-center">
            <Button
              variant="secondary"
              size="sm"
              onClick={loadOlder}
              disabled={loadingMore}
            >
              <ChevronDown aria-hidden />
              {loadingMore ? "Loading…" : "Load older"}
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function MomentSkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-label="Loading activity">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-2 py-1.5">
          <Skeleton className="size-9 shrink-0 rounded-block" />
          <Skeleton className="h-4 flex-1" />
          <Skeleton className="h-3 w-12 shrink-0" />
        </div>
      ))}
    </div>
  );
}
