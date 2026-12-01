import { generateDailySummariesForDate } from "@beacon/shared/summary-service";
import { defineVerb } from "./registry.js";

// Admin-only re-run of the daily summary for a specific UTC date.
// The shared service's contract is "DELETE all rows for the date,
// then INSERT": a partial rerun isn't possible by design, so callers
// don't need to worry about leaving stale rows.
export const regenerate = defineVerb(
  "summary.regenerate",
  async ({ date }, { db }) => {
    const result = generateDailySummariesForDate(db, date);
    return {
      date: result.date,
      playerSummariesWritten: result.playerSummariesWritten,
      worldSummaryWritten: result.worldSummaryWritten,
    };
  },
);
