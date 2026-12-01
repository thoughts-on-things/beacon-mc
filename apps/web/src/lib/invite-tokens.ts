import "server-only";
import { createHash, createHmac, randomInt } from "node:crypto";
import { requireEnv } from "@beacon/shared/util";
import {
  INVITE_CODE_ALPHABET,
  INVITE_CODE_LENGTH,
  isInviteCode,
  normalizeInviteCode,
} from "./invite-code-format";

export {
  formatInviteCode,
  INVITE_CODE_ALPHABET,
  INVITE_CODE_LENGTH,
  isInviteCode,
  normalizeInviteCode,
} from "./invite-code-format";

const INVITE_CODE_HASH_PREFIX = "hmac:";

export function createInviteCode(): string {
  let code = "";
  for (let i = 0; i < INVITE_CODE_LENGTH; i += 1) {
    code += INVITE_CODE_ALPHABET[randomInt(INVITE_CODE_ALPHABET.length)];
  }
  return code;
}

export function hashInviteCode(value: string): string {
  const code = normalizeInviteCode(value);
  return (
    INVITE_CODE_HASH_PREFIX +
    createHmac("sha256", requireEnv("BEACON_SESSION_SECRET"))
      .update(code, "utf8")
      .digest("hex")
  );
}

export function hashLegacyInviteToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function inviteCredentialHashes(value: string): string[] {
  const raw = value.trim();
  if (!raw) return [];

  const hashes = new Set<string>();
  if (isInviteCode(raw)) {
    hashes.add(hashInviteCode(raw));
  }
  hashes.add(hashLegacyInviteToken(raw));
  return [...hashes];
}
