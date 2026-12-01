/**
 * The user-facing install stepper model for the launching screen.
 *
 * Pure mapping from engine phases to step states so the regression for
 * "stuck on Starting the game" stays covered: `done` must render every
 * step complete (no active spinner), not leave the last step spinning.
 */
import type { LaunchPhase } from "@beacon/launch";

/** The four user-facing install steps, in order. */
export const LAUNCH_STEPS = [
  "Preparing",
  "Downloading files",
  "Java runtime",
  "Mod loader",
  "Starting the game",
] as const;

/** Which step each engine phase belongs to (verify folds into Downloading).
 *  `done` maps past the last index so every step renders complete. */
export const PHASE_STEP: Record<LaunchPhase, number> = {
  resolve: 0,
  plan: 0,
  download: 1,
  verify: 1,
  java: 2,
  loader: 3,
  spawn: 4,
  done: LAUNCH_STEPS.length,
};

export type LaunchStepState = "done" | "active" | "pending";

/** State of step `index` while the engine reports `phase`. */
export function launchStepState(
  phase: LaunchPhase,
  index: number,
): LaunchStepState {
  const current = PHASE_STEP[phase];
  return index < current ? "done" : index === current ? "active" : "pending";
}
