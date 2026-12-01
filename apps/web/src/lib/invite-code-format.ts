export const INVITE_CODE_LENGTH = 7;
export const INVITE_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function normalizeInviteCode(value: string): string {
  return value.toUpperCase().replace(/[\s-]+/g, "").trim();
}

export function isInviteCode(value: string): boolean {
  const code = normalizeInviteCode(value);
  return (
    code.length === INVITE_CODE_LENGTH &&
    [...code].every((ch) => INVITE_CODE_ALPHABET.includes(ch))
  );
}

export function formatInviteCode(value: string): string {
  const code = normalizeInviteCode(value);
  return code.length > 3 ? `${code.slice(0, 3)}-${code.slice(3)}` : code;
}
