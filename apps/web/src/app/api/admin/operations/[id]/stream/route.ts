import { NextRequest } from "next/server";
import { sleep } from "@beacon/shared/util";
import { getCurrentUser } from "@/lib/session";
import {
  isTerminal,
  readOperation,
  readOperationLog,
} from "@/lib/operations";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// SSE stream for a single operation. The client opens this with
// `?since=<lastSeq>` so a tab refresh mid-restart picks up exactly the
// log entries it missed plus the live tail.
//
// The web container reads sqlite directly: same database admin-rpc
// writes to: so the UI keeps rendering progress even if admin-rpc is
// the thing being restarted (it isn't, but the architecture supports
// it). We poll every 750ms; in a friends-and-family deployment with at
// most one admin watching at a time, that's fine.
const POLL_INTERVAL_MS = 750;
const MAX_DURATION_MS = 10 * 60 * 1000;

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const me = await getCurrentUser();
  if (!me || me.profile.role !== "admin" || me.profile.status !== "approved") {
    return new Response("forbidden", { status: 403 });
  }
  const { id } = await ctx.params;

  const url = new URL(req.url);
  const sinceParam = url.searchParams.get("since");
  let since = sinceParam ? Math.max(0, Number(sinceParam) || 0) : 0;

  const op = readOperation(id);
  if (!op) {
    return new Response("not found", { status: 404 });
  }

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

      // Initial snapshot: current op state + every log entry above `since`.
      const initial = readOperation(id);
      if (!initial) {
        send("error", { message: "not found" });
        controller.close();
        return;
      }
      send("operation", serializeOp(initial));
      const initialEntries = readOperationLog(id, { since });
      for (const entry of initialEntries) {
        send("log", serializeLog(entry));
        since = entry.seq;
      }

      let lastStatus = initial.status;
      let lastPhase = initial.phase;
      let lastProgress = initial.progress;
      if (isTerminal(lastStatus)) {
        send("done", { status: lastStatus });
        controller.close();
        return;
      }

      const deadline = Date.now() + MAX_DURATION_MS;
      let aborted = false;
      req.signal.addEventListener("abort", () => {
        aborted = true;
      });

      while (!aborted && Date.now() < deadline) {
        await sleep(POLL_INTERVAL_MS);
        if (aborted) break;

        const newEntries = readOperationLog(id, { since });
        for (const entry of newEntries) {
          send("log", serializeLog(entry));
          since = entry.seq;
        }
        const current = readOperation(id);
        if (!current) {
          send("error", { message: "operation gone" });
          break;
        }
        // Emit state changes so the client doesn't have to derive them
        // from log entries.
        if (
          current.status !== lastStatus ||
          current.phase !== lastPhase ||
          current.progress !== lastProgress
        ) {
          send("operation", serializeOp(current));
          lastStatus = current.status;
          lastPhase = current.phase;
          lastProgress = current.progress;
        }
        if (isTerminal(current.status)) {
          send("done", { status: current.status });
          break;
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

function serializeOp(op: ReturnType<typeof readOperation> & object) {
  return {
    id: op.id,
    kind: op.kind,
    status: op.status,
    phase: op.phase,
    progress: op.progress,
    errorMessage: op.errorMessage,
    argsJson: op.argsJson,
    createdAt: op.createdAt.getTime(),
    startedAt: op.startedAt?.getTime() ?? null,
    endedAt: op.endedAt?.getTime() ?? null,
  };
}

function serializeLog(entry: {
  id: string;
  seq: number;
  ts: Date;
  level: "info" | "warn" | "error";
  message: string;
  phase: string | null;
}) {
  return {
    id: entry.id,
    seq: entry.seq,
    ts: entry.ts.getTime(),
    level: entry.level,
    message: entry.message,
    phase: entry.phase,
  };
}

