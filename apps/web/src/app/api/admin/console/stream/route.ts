import { NextRequest } from "next/server";
import { sleep } from "@beacon/shared/util";
import { getCurrentUser } from "@/lib/session";
import { readConsoleSince, type ConsoleLine } from "@/lib/console";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// SSE stream for the live operator console. The browser opens this with
// `?since=<lastSeq>` so a reconnect (or a tab refresh) resumes from exactly the
// console_log rows it missed. Like the operations stream, web reads the same
// sqlite admin-rpc writes to and polls it — no duplex channel needed. The feed
// is long-lived, so there's no terminal "done"; the client reconnects with its
// latest cursor when the stream ends.
const POLL_INTERVAL_MS = 750;
const MAX_DURATION_MS = 30 * 60 * 1000;
const BATCH_LIMIT = 1000;

export async function GET(req: NextRequest): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new Response("forbidden", { status: 403 });
  }

  const url = new URL(req.url);
  const sinceParam = url.searchParams.get("since");
  let since = sinceParam ? Math.max(0, Number(sinceParam) || 0) : 0;

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        } catch {
          // Already closed.
        }
      };

      // Catch-up: everything above the cursor the client opened with.
      for (const entry of readConsoleSince(since, BATCH_LIMIT)) {
        send("log", entry);
        since = entry.seq;
      }
      send("ready", { since });

      const deadline = Date.now() + MAX_DURATION_MS;
      let aborted = false;
      req.signal.addEventListener("abort", () => {
        aborted = true;
      });

      while (!aborted && Date.now() < deadline) {
        await sleep(POLL_INTERVAL_MS);
        if (aborted) break;
        const rows: ConsoleLine[] = readConsoleSince(since, BATCH_LIMIT);
        for (const entry of rows) {
          send("log", entry);
          since = entry.seq;
        }
      }
      try {
        controller.close();
      } catch {
        // Already closed.
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
      connection: "keep-alive",
    },
  });
}
