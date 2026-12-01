import type { InviteApprovalMode } from "@beacon/shared/db";

const inviteApprovalModeOptions = [
  "manual",
  "auto_approve",
] as const satisfies readonly InviteApprovalMode[];

const EXPIRATION_DAYS = new Map([
  ["1", 1],
  ["7", 7],
  ["30", 30],
  ["90", 90],
]);

export type InviteStatus = "active" | "used" | "expired" | "revoked";
export type JoinInviteGate =
  | { ok: true }
  | {
      ok: false;
      reason: "missing-code" | "not-found" | "revoked" | "used" | "expired";
    };

export function parseApprovalMode(
  value: FormDataEntryValue | null,
): InviteApprovalMode | null {
  return inviteApprovalModeOptions.includes(value as InviteApprovalMode)
    ? (value as InviteApprovalMode)
    : null;
}

export function parseMaxUses(value: FormDataEntryValue | null): number | null {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 500) return null;
  return parsed;
}

export function parseExpiration(
  value: FormDataEntryValue | null,
  now = new Date(),
): Date | null | undefined {
  const raw = String(value ?? "7");
  if (raw === "never") return null;
  const days = EXPIRATION_DAYS.get(raw);
  if (!days) return undefined;
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
}

export function parseLabel(value: FormDataEntryValue | null): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  return raw.length > 80 ? raw.slice(0, 80) : raw;
}

export function inviteStatus(
  invite: {
    revokedAt: Date | null;
    expiresAt: Date | null;
    useCount: number;
    maxUses: number;
  },
  now = new Date(),
): InviteStatus {
  if (invite.revokedAt) return "revoked";
  if (invite.useCount >= invite.maxUses) return "used";
  if (invite.expiresAt && invite.expiresAt.getTime() <= now.getTime()) {
    return "expired";
  }
  return "active";
}

export function buildInviteUrl(baseUrl: string, code: string): string {
  const trimmed = baseUrl.replace(/\/$/, "");
  return `${trimmed}/join?code=${encodeURIComponent(code)}`;
}

export function activeInviteGate(
  invite: {
    revokedAt: Date | null;
    expiresAt: Date | null;
    useCount: number;
    maxUses: number;
  } | null,
  now = new Date(),
): JoinInviteGate {
  if (!invite) return { ok: false, reason: "not-found" };
  const status = inviteStatus(invite, now);
  if (status !== "active") return { ok: false, reason: status };
  return { ok: true };
}

export function joinInviteGate(
  code: string,
  invite: Parameters<typeof activeInviteGate>[0],
  now = new Date(),
): JoinInviteGate {
  if (!code.trim()) return { ok: false, reason: "missing-code" };
  return activeInviteGate(invite, now);
}
