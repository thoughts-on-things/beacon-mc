"use client";

import { useMemo } from "react";

import type { ActivityEvent } from "@beacon/shared/activity-service";
import { cn } from "@thoughts-on-things/beacon-ui";
import { buildMoments } from "@/lib/activity-moments";
import { FeedMoment } from "@/components/feed-moment";

// Presentational feed shared by the home Live feed and the /today stream.
// Groups the raw event list into moments on every render (cheap, memoised),
// so a re-poll re-groups without any server round-trip.
export function MomentList({
  events,
  className,
}: {
  events: ActivityEvent[];
  className?: string;
}) {
  const moments = useMemo(() => buildMoments(events), [events]);
  return (
    <ul aria-live="polite" className={cn("flex flex-col", className)}>
      {moments.map((moment, idx) => (
        <FeedMoment key={moment.id} moment={moment} divider={idx > 0} />
      ))}
    </ul>
  );
}
