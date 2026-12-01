// Best-effort writer for the web-triggered upgrade status file. Active only
// when BEACON_UPGRADE_STATUS_FILE is set (i.e. this process is the helper
// admin-rpc spawned); a no-op for a human running `beacon upgrade`. Mirrors
// the shape in packages/shared/src/upgrade-status.ts — keep them in lock-step.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const SCHEMA = 1;
// Keep updatedAt fresh during long phases so the admin-rpc-side staleness
// check doesn't read a live upgrade as crashed. Must be well under the shared
// UPGRADE_STALE_MS (5 min).
const HEARTBEAT_MS = 30_000;

export type CliUpgradePhase =
  | "starting"
  | "pulling"
  | "recreating"
  | "waiting"
  | "succeeded"
  | "rolling-back"
  | "rolledback"
  | "failed";

export type UpgradeReporter = {
  readonly active: boolean;
  phase(phase: CliUpgradePhase, message?: string): void;
  finish(
    phase: "succeeded" | "rolledback" | "failed",
    opts?: { error?: string; message?: string },
  ): void;
};

const NOOP: UpgradeReporter = {
  active: false,
  phase() {},
  finish() {},
};

export function startUpgradeReporter(target: string): UpgradeReporter {
  const path = process.env.BEACON_UPGRADE_STATUS_FILE?.trim();
  if (!path) return NOOP;

  const previous = process.env.BEACON_UPGRADE_PREVIOUS?.trim() || "latest";
  const requestedByUserId = process.env.BEACON_UPGRADE_USER?.trim() || null;
  const startedAt = Date.now();

  let lastPhase: CliUpgradePhase = "starting";
  let lastMessage: string | null = null;

  const write = (
    phase: CliUpgradePhase,
    opts: {
      message: string | null;
      error: string | null;
      done: boolean;
      ok: boolean | null;
    },
  ): void => {
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        JSON.stringify(
          {
            schema: SCHEMA,
            target,
            previous,
            phase,
            done: opts.done,
            ok: opts.ok,
            message: opts.message,
            error: opts.error,
            startedAt,
            updatedAt: Date.now(),
            requestedByUserId,
          },
          null,
          2,
        ),
        "utf8",
      );
    } catch {
      // best-effort: never let a status write fail the upgrade
    }
  };

  const heartbeat = setInterval(() => {
    write(lastPhase, { message: lastMessage, error: null, done: false, ok: null });
  }, HEARTBEAT_MS);
  heartbeat.unref();

  write("starting", {
    message: "Preparing upgrade…",
    error: null,
    done: false,
    ok: null,
  });

  return {
    active: true,
    phase(phase, message) {
      lastPhase = phase;
      lastMessage = message ?? null;
      write(phase, { message: message ?? null, error: null, done: false, ok: null });
    },
    finish(phase, o = {}) {
      clearInterval(heartbeat);
      write(phase, {
        message: o.message ?? null,
        error: o.error ?? null,
        done: true,
        ok: phase === "succeeded",
      });
    },
  };
}
