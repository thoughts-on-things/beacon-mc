/**
 * Microsoft sign-in + Minecraft identity, the webview half.
 *
 * The native shell (src-tauri/src/auth.rs) owns the Microsoft OAuth device-code
 * flow and the keychain — the refresh token never reaches here. This module:
 *   - drives the sign-in poll loop over the Rust commands (`signInWithDeviceCode`),
 *   - resolves a launch-ready `PlayerIdentity` by acquiring a fresh Microsoft
 *     access token from Rust and trading it for a Minecraft session via the
 *     shared `@beacon/shared` exchange (`resolveIdentity`),
 *   - exposes the signed-in account for display (`useAccount`).
 *
 * Only the short-lived Microsoft access token and the Minecraft session token
 * cross into the webview (the latter must — it's the game's `--accessToken`).
 * Neither, nor the refresh token, is ever sent to Beacon/Atlas or logged.
 */
import { useSyncExternalStore } from "react";

import type { PlayerIdentity } from "@beacon/launch";
import { getMinecraftSession, MinecraftAuthError } from "@thoughts-on-things/beacon-minecraft/minecraft-auth";
import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

import { isTauri } from "./tauri";

/** Public client id for the launcher's Azure app (device-code, no secret). Set
 *  at build time via `VITE_MICROSOFT_CLIENT_ID`; empty = sign-in not configured. */
// `import.meta.env` is Vite-injected; guard it so modules that import this one
// (transitively, via beacon-session) still load under the plain node test runner.
const MICROSOFT_CLIENT_ID = (import.meta.env?.VITE_MICROSOFT_CLIENT_ID ?? "").trim();

/** `offline_access` yields the refresh token; `XboxLive.signin` is all the
 *  Xbox→Minecraft exchange needs. Matches the broker's scope minus the broker's
 *  deliberate omission of offline_access (it keeps no refresh token; we do). */
const SCOPE = "XboxLive.signin offline_access";

/** True when a client id is configured. Sign-in still requires Tauri (the
 *  commands don't exist in the browser preview). */
export function isMicrosoftAuthConfigured(): boolean {
  return MICROSOFT_CLIENT_ID.length > 0;
}

/* ── Signed-in account (display + identity reuse) ─────────────────────── */

export interface LauncherAccount {
  /** Dashed Minecraft UUID. */
  uuid: string;
  /** Minecraft username (from Minecraft Services, not a form). */
  username: string;
}

let account: LauncherAccount | null = null;
const accountListeners = new Set<() => void>();

function setAccount(next: LauncherAccount | null): void {
  account = next;
  for (const listener of accountListeners) listener();
}

/** Reactive read of the signed-in account (null until resolved or signed out). */
export function useAccount(): LauncherAccount | null {
  return useSyncExternalStore(
    (cb) => {
      accountListeners.add(cb);
      return () => accountListeners.delete(cb);
    },
    () => account,
    () => null,
  );
}

/* ── Device-code sign-in ──────────────────────────────────────────────── */

interface DeviceCodeStartDto {
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
  message: string | null;
}

interface PollResultDto {
  status: "complete" | "pending" | "slow_down" | "expired" | "declined" | "error";
  message?: string;
}

/** What the UI shows the user while they authorize on another device. */
export interface DeviceCodePrompt {
  userCode: string;
  verificationUri: string;
  message: string | null;
  expiresIn: number;
}

export type SignInResult =
  | { ok: true }
  | { ok: false; reason: "expired" | "declined" | "cancelled" | "error"; message?: string };

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Run the device-code sign-in: request a code (handed to `onPrompt` for
 * display), then poll until the user authorizes, the code expires, or the
 * caller aborts. Honors the server interval + `slow_down` back-off. A successful
 * sign-in stores the refresh token in the keychain (Rust side); the caller
 * should then `resolveIdentity` to confirm a usable Minecraft account.
 */
export async function signInWithDeviceCode(
  onPrompt: (prompt: DeviceCodePrompt) => void,
  signal?: AbortSignal,
): Promise<SignInResult> {
  if (!isTauri()) {
    return { ok: false, reason: "error", message: "Sign-in is only available in the desktop app." };
  }
  if (!isMicrosoftAuthConfigured()) {
    return {
      ok: false,
      reason: "error",
      message: "Microsoft sign-in isn't configured (set VITE_MICROSOFT_CLIENT_ID).",
    };
  }

  let start: DeviceCodeStartDto;
  try {
    start = await invoke<DeviceCodeStartDto>("auth_device_start", {
      clientId: MICROSOFT_CLIENT_ID,
      scope: SCOPE,
    });
  } catch (error) {
    return { ok: false, reason: "error", message: errorMessage(error) };
  }
  onPrompt({
    userCode: start.userCode,
    verificationUri: start.verificationUri,
    message: start.message,
    expiresIn: start.expiresIn,
  });

  let interval = Math.max(start.interval, 1);
  const deadline = Date.now() + start.expiresIn * 1000;
  while (Date.now() < deadline) {
    if (signal?.aborted) return { ok: false, reason: "cancelled" };
    await delay(interval * 1000, signal);
    if (signal?.aborted) return { ok: false, reason: "cancelled" };

    let poll: PollResultDto;
    try {
      poll = await invoke<PollResultDto>("auth_device_poll", { clientId: MICROSOFT_CLIENT_ID });
    } catch {
      // A transient poll failure (network blip, 5xx) shouldn't abort sign-in —
      // keep polling until the code actually expires.
      continue;
    }
    switch (poll.status) {
      case "complete":
        return { ok: true };
      case "pending":
        break;
      case "slow_down":
        interval += 5;
        break;
      case "expired":
        return { ok: false, reason: "expired" };
      case "declined":
        return { ok: false, reason: "declined" };
      default:
        return { ok: false, reason: "error", message: poll.message };
    }
  }
  return { ok: false, reason: "expired" };
}

/**
 * Silently acquire a fresh Microsoft access token from the stored refresh token
 * (Rust → keychain → Microsoft). Returns null when there's no stored account or
 * it was revoked. The launcher hands this to Atlas — the broker — to verify its
 * Minecraft identity when linking a Beacon session (see ./beacon-session.ts);
 * the token reaches only Atlas and Microsoft, never a Beacon. The refresh token
 * never leaves Rust.
 */
export async function acquireMicrosoftAccessToken(): Promise<string | null> {
  if (!isTauri() || !isMicrosoftAuthConfigured()) return null;
  return invoke<string | null>("auth_acquire_access_token", {
    clientId: MICROSOFT_CLIENT_ID,
    scope: SCOPE,
  });
}

/* ── Identity resolution ──────────────────────────────────────────────── */

/**
 * Resolve a launch-ready Minecraft identity from the stored account: acquire a
 * fresh Microsoft access token (Rust → keychain refresh token → Microsoft), then
 * trade it for a Minecraft session. Returns null when there's no stored account
 * or it was revoked (the caller routes to sign-in). Throws a `MinecraftAuthError`
 * when the account exists but can't play (no Minecraft, child account, …) — the
 * caller surfaces that message.
 */
export async function resolveIdentity(): Promise<PlayerIdentity | null> {
  if (!isTauri() || !isMicrosoftAuthConfigured()) return null;

  const accessToken = await invoke<string | null>("auth_acquire_access_token", {
    clientId: MICROSOFT_CLIENT_ID,
    scope: SCOPE,
  });
  if (!accessToken) {
    setAccount(null);
    return null;
  }

  const session = await getMinecraftSession(accessToken, tauriFetch as typeof fetch);
  setAccount({ uuid: session.profile.uuid, username: session.profile.name });
  return {
    uuid: session.profile.uuid,
    username: session.profile.name,
    accessToken: session.accessToken,
  };
}

/** Errors that mean the account fundamentally can't play Minecraft (vs a
 *  transient network/service failure worth retrying). */
const UNPLAYABLE_CODES = new Set([
  "minecraft-profile-missing",
  "xsts-no-xbox-account",
  "xsts-child-account",
  "xsts-account-banned",
  "xsts-region-unavailable",
  "xsts-adult-verification",
]);

/** True when a resolve error means this account can never play (so the right
 *  move is to sign out + explain), not a transient failure to retry. */
export function isUnplayableAccountError(error: unknown): boolean {
  return error instanceof MinecraftAuthError && UNPLAYABLE_CODES.has(error.code);
}

/** Whether a refresh token is stored (the boot-time signed-in gate). */
export async function hasStoredAccount(): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    return await invoke<boolean>("auth_has_token");
  } catch {
    return false;
  }
}

/** Populate the account store for display if it isn't already, best-effort.
 *  Swallows errors — the account panel falls back to a generic label. */
export async function ensureAccount(): Promise<void> {
  if (account || !isTauri()) return;
  try {
    await resolveIdentity();
  } catch {
    // An unplayable account (child/no-Minecraft) still shows as signed in here;
    // the blocking message appears when they try to launch.
  }
}

/** Forget the stored refresh token and clear the in-memory account. */
export async function signOut(): Promise<void> {
  setAccount(null);
  if (!isTauri()) return;
  try {
    await invoke("auth_sign_out");
  } catch {
    // Already gone / keychain unreachable — the UI is signed out regardless.
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Sign-in failed.";
}
