import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  smartSleepMode,
  smartSleepSeconds,
  type SmartSleepMode,
} from "@beacon/shared/smart-sleep";
import { getLiveContainerEnv } from "./live-container-env.js";

const COORDINATOR_SENTINEL = "beacon: native-or-disabled smart sleep\n";
const WAKE_LEASE_SENTINEL = "beacon: temporary wake lease\n";
const RECONCILE_INTERVAL_MS = 30_000;
const WAKE_TIMEOUT_MS = 8_000;
const WAKE_LEASE_MS = 15_000;
const PENDING_POLICY_TTL_MS = 30 * 60_000;

type WakeState = {
  inFlight: Promise<boolean> | null;
  leaseTimer: NodeJS.Timeout | null;
  ownsLease: boolean;
};

const wakeStates = new Map<string, WakeState>();
type PendingPolicy = {
  env: Readonly<Record<string, string | undefined>>;
  mode: SmartSleepMode;
  expiresAt: number;
};
const pendingPolicies = new Map<string, PendingPolicy>();
let nativePolicyKey: string | null = null;
let nativeEmptySinceMs: number | null = null;
let nativeSleepInferred = false;

function dataDir(): string {
  return process.env.DATA_DIR ?? "/mc-data";
}

function marker(name: ".paused" | ".skip-pause", root = dataDir()): string {
  return path.join(root, name);
}

export function isSmartSleepPaused(root = dataDir()): boolean {
  return existsSync(marker(".paused", root));
}

/** True for the legacy SIGSTOP marker or a conservatively inferred native pause. */
export function isSmartSleepActive(root = dataDir()): boolean {
  return isSmartSleepPaused(root) || nativeSleepInferred;
}

function configureNativeInference(
  env: Readonly<Record<string, string | undefined>>,
): { mode: SmartSleepMode; seconds: number } {
  const seconds = smartSleepSeconds(env);
  const mode = smartSleepMode(env.VERSION, seconds);
  const key = `${mode}:${env.VERSION?.trim() ?? ""}:${seconds}`;
  if (key !== nativePolicyKey) {
    nativePolicyKey = key;
    nativeEmptySinceMs = null;
    nativeSleepInferred = false;
  }
  return { mode, seconds };
}

/**
 * Infer Mojang's native pause from authoritative player counts. Native pause
 * has no marker or RCON flag, so Beacon waits the full configured idle delay
 * after its first empty observation and resets immediately on any player.
 */
export function observeSmartSleepPlayerCount(
  env: Readonly<Record<string, string | undefined>>,
  online: number | null,
  nowMs = Date.now(),
): boolean {
  const { mode, seconds } = configureNativeInference(env);
  if (mode !== "native" || online === null) return nativeSleepInferred;
  if (online > 0) {
    nativeEmptySinceMs = null;
    nativeSleepInferred = false;
    return false;
  }
  nativeEmptySinceMs ??= nowMs;
  nativeSleepInferred = nowMs - nativeEmptySinceMs >= seconds * 1_000;
  return nativeSleepInferred;
}

export function resetSmartSleepInference(): void {
  nativePolicyKey = null;
  nativeEmptySinceMs = null;
  nativeSleepInferred = false;
}

function readMarker(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function writeOwnedMarker(file: string, content: string): boolean {
  try {
    writeFileSync(file, content, { encoding: "utf8", flag: "wx" });
    return true;
  } catch {
    // An operator-owned `.skip-pause` is authoritative. Never overwrite it.
    return readMarker(file) === content;
  }
}

export function reconcileSmartSleepMarker(
  env: Readonly<Record<string, string | undefined>>,
  root = dataDir(),
): SmartSleepMode {
  const liveMode = smartSleepMode(env.VERSION, smartSleepSeconds(env));
  const pending = pendingPolicies.get(root);
  if (pending) {
    if (Date.now() >= pending.expiresAt || liveMode === pending.mode) {
      pendingPolicies.delete(root);
    } else {
      return applySmartSleepMarker(pending.env, root);
    }
  }
  return applySmartSleepMarker(env, root);
}

export type SmartSleepPolicyLease = {
  cancel: (fallbackEnv?: Readonly<Record<string, string | undefined>>) => void;
};

/**
 * Hold marker reconciliation on a container's pending policy while a recreate
 * boots. The coordinator keeps using it until Docker inspect observes the new
 * mode, preventing a cached pre-recreate env from undoing the stopped-window
 * marker. The expiry is crash safety; known rollback paths cancel immediately.
 */
export function stageSmartSleepPolicy(
  env: Readonly<Record<string, string | undefined>>,
  root = dataDir(),
): SmartSleepPolicyLease {
  const snapshot = { ...env };
  const pending: PendingPolicy = {
    env: snapshot,
    mode: smartSleepMode(snapshot.VERSION, smartSleepSeconds(snapshot)),
    expiresAt: Date.now() + PENDING_POLICY_TTL_MS,
  };
  pendingPolicies.set(root, pending);
  applySmartSleepMarker(snapshot, root);
  return {
    cancel(fallbackEnv) {
      if (pendingPolicies.get(root) !== pending) return;
      pendingPolicies.delete(root);
      if (fallbackEnv) applySmartSleepMarker(fallbackEnv, root);
    },
  };
}

function applySmartSleepMarker(
  env: Readonly<Record<string, string | undefined>>,
  root: string,
): SmartSleepMode {
  const seconds = smartSleepSeconds(env);
  const mode = smartSleepMode(env.VERSION, seconds);
  configureNativeInference(env);
  const skip = marker(".skip-pause", root);
  const current = readMarker(skip);

  if (mode === "legacy") {
    // Remove only Beacon's own parking marker. A user's `.skip-pause` remains
    // an explicit temporary override of smart sleep. A wake lease left behind
    // by an admin-rpc crash is also ours and must not disable sleep forever.
    if (
      current === COORDINATOR_SENTINEL ||
      (current === WAKE_LEASE_SENTINEL && !wakeStates.get(root)?.ownsLease)
    ) {
      try {
        unlinkSync(skip);
      } catch {
        // Retried on the next coordinator tick.
      }
    }
  } else if (current === null) {
    // On native releases the itzg daemon is deliberately parked so two pause
    // implementations never race. Disabled mode uses the same parking marker.
    writeOwnedMarker(skip, COORDINATOR_SENTINEL);
  }

  return mode;
}

export type SmartSleepCoordinator = { stop: () => void };

export function startSmartSleepCoordinator(options: {
  liveEnv?: () => Promise<Record<string, string>>;
  intervalMs?: number;
  onError?: (error: unknown) => void;
} = {}): SmartSleepCoordinator {
  const liveEnv = options.liveEnv ?? getLiveContainerEnv;
  const onError = options.onError ?? ((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[smart-sleep] reconcile failed: ${message}`);
  });
  let stopped = false;
  let running = false;
  let lastMode: SmartSleepMode | null = null;

  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const env = await liveEnv();
      const mode = reconcileSmartSleepMarker(env);
      if (mode !== lastMode) {
        const liveMode = smartSleepMode(env.VERSION, smartSleepSeconds(env));
        const detail = mode === liveMode
          ? `${smartSleepSeconds(env)}s; Minecraft ${env.VERSION ?? "unknown"}`
          : "pending container recreate";
        console.log(
          `[smart-sleep] ${mode} mode (${detail})`,
        );
        lastMode = mode;
      }
    } catch (error) {
      onError(error);
    } finally {
      running = false;
    }
  };

  void tick();
  const interval = setInterval(() => void tick(), options.intervalMs ?? RECONCILE_INTERVAL_MS);
  interval.unref?.();
  return {
    stop() {
      stopped = true;
      clearInterval(interval);
    },
  };
}

function scheduleWakeLeaseRelease(root: string, skip: string, state: WakeState): void {
  if (state.leaseTimer) clearTimeout(state.leaseTimer);
  state.leaseTimer = setTimeout(() => {
    state.leaseTimer = null;
    if (state.ownsLease) {
      state.ownsLease = false;
      if (readMarker(skip) === WAKE_LEASE_SENTINEL) {
        try {
          unlinkSync(skip);
        } catch {
          // The coordinator or next wake retries; never remove an unknown marker.
        }
      }
    }
    if (!state.inFlight) wakeStates.delete(root);
  }, WAKE_LEASE_MS);
  state.leaseTimer.unref?.();
}

async function knockRcon(): Promise<void> {
  const host = process.env.RCON_HOST ?? "minecraft";
  const port = Number(process.env.RCON_PORT ?? 25575);
  await new Promise<void>((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = () => {
      socket.destroy();
      resolve();
    };
    socket.once("connect", done);
    socket.once("error", done);
    socket.setTimeout(1_000, done);
  });
}

type WakeDeps = { knock?: () => Promise<void> };

/** Wake a legacy-paused Java process before a deliberate RCON action. */
export function wakeSmartSleepForRcon(
  root = dataDir(),
  deps: WakeDeps = {},
): Promise<boolean> {
  const existing = wakeStates.get(root)?.inFlight;
  if (existing) return existing;
  if (!isSmartSleepPaused(root)) return Promise.resolve(false);

  const state = wakeStates.get(root) ?? {
    inFlight: null,
    leaseTimer: null,
    ownsLease: false,
  };
  wakeStates.set(root, state);
  const wake = performWake(root, state, deps).finally(() => {
    state.inFlight = null;
    if (!state.ownsLease && !state.leaseTimer) wakeStates.delete(root);
  });
  state.inFlight = wake;
  return wake;
}

async function performWake(
  root: string,
  state: WakeState,
  deps: WakeDeps,
): Promise<boolean> {
  const skip = marker(".skip-pause", root);
  const current = readMarker(skip);
  if (current === null) {
    state.ownsLease = writeOwnedMarker(skip, WAKE_LEASE_SENTINEL);
  } else if (current === WAKE_LEASE_SENTINEL) {
    state.ownsLease = true;
  }
  if (state.ownsLease) scheduleWakeLeaseRelease(root, skip, state);

  await (deps.knock ?? knockRcon)();
  const deadline = Date.now() + WAKE_TIMEOUT_MS;
  while (isSmartSleepPaused(root) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (isSmartSleepPaused(root)) {
    throw new Error("Minecraft smart sleep did not resume within 8 seconds");
  }
  return true;
}
