import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

import type { MapRenderProgress, MapState } from "./map-status.js";

const TERMINATE_GRACE_MS = 10_000;
const RENDER_NICE = (process.env.MAP_RENDER_NICE ?? "19").trim();
const RENDER_IONICE_CLASS = (process.env.MAP_RENDER_IONICE_CLASS ?? "3").trim();

function onPath(bin: string, exists: (path: string) => boolean = existsSync): boolean {
  return (process.env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .some((dir) => exists(join(dir, bin)));
}

export function resolveRenderSpawn(
  binArgs: string[],
  opts: {
    command: string;
    nice?: string;
    ioniceClass?: string;
    has?: (bin: string) => boolean;
  },
): { command: string; args: string[] } {
  const has = opts.has ?? onPath;
  const nice = opts.nice ?? RENDER_NICE;
  const ioniceClass = opts.ioniceClass ?? RENDER_IONICE_CLASS;
  const enabled = (value: string) => value !== "" && value.toLowerCase() !== "off";

  let command = opts.command;
  let args = binArgs;
  if (enabled(ioniceClass) && has("ionice")) {
    args = ["-c", ioniceClass, command, ...args];
    command = "ionice";
  }
  if (enabled(nice) && has("nice")) {
    args = ["-n", nice, command, ...args];
    command = "nice";
  }
  return { command, args };
}

export type RenderPassResult =
  | { ok: true }
  | {
      ok: false;
      state: MapState;
      message: string;
      exitCode: number | null;
    };

export type RenderPass = (opts?: {
  onChild?: (child: ChildProcess) => void;
  onProgress?: (progress: Omit<MapRenderProgress, "updatedAt">) => void;
}) => Promise<RenderPassResult>;

export function terminateChild(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const force = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {}
    }, TERMINATE_GRACE_MS);
    proc.once("exit", () => {
      clearTimeout(force);
      resolve();
    });
    try {
      proc.kill("SIGTERM");
    } catch {
      clearTimeout(force);
      resolve();
    }
  });
}
