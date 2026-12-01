// Host-wide upgrade lock, CLI side. The web self-upgrade helper runs as a
// fixed-name container (`beacon-upgrade-helper`) whose existence IS the
// host-global mutex (see @beacon/shared/upgrade-helper). Before a terminal
// `beacon upgrade` mutates anything it checks for a running helper so it
// can't race a web-triggered upgrade on the same host.

import {
  UPGRADE_HELPER_CONTAINER,
  upgradeHelperHold,
  type UpgradeHelperHold,
} from "@beacon/shared/upgrade-helper";

import { run, type CommandResult } from "./exec.js";

const INSPECT_TIMEOUT_MS = 15_000;

type InspectRunner = (
  command: string,
  args: string[],
  opts: { quiet?: boolean; timeoutMs?: number },
) => Promise<CommandResult>;

/**
 * Pure: parse `docker inspect --format '{{.State.Running}} {{json .Config.Labels}}'`
 * output into the lock holder, or null when the helper is not running.
 */
export function parseHelperInspect(stdout: string): UpgradeHelperHold | null {
  const line = stdout.trim();
  const space = line.indexOf(" ");
  if (space === -1) return null;
  if (line.slice(0, space) !== "true") return null;
  try {
    const labels = JSON.parse(line.slice(space + 1)) as
      | Record<string, string>
      | null;
    return upgradeHelperHold(labels);
  } catch {
    // Running but unreadable labels: still held, holder unknown.
    return { project: null, target: null };
  }
}

/**
 * The current lock holder, or null when no upgrade helper is running. A
 * docker failure (container absent, daemon down) reads as "not held" — the
 * commands that follow will surface real daemon problems on their own.
 */
export async function runningUpgradeHelperHold(
  runner: InspectRunner = run,
): Promise<UpgradeHelperHold | null> {
  const result = await runner(
    "docker",
    [
      "inspect",
      "--format",
      "{{.State.Running}} {{json .Config.Labels}}",
      UPGRADE_HELPER_CONTAINER,
    ],
    { quiet: true, timeoutMs: INSPECT_TIMEOUT_MS },
  );
  if (result.code !== 0) return null;
  return parseHelperInspect(result.stdout);
}
