import "server-only";

import { SignJWT, jwtVerify } from "jose";
import { requireEnv } from "@beacon/shared/util";

const JOIN_TICKET_TTL_SECONDS = 10 * 60;

type InviteJoinTicket = {
  inviteId: string;
};

function secretKey(): Uint8Array {
  return new TextEncoder().encode(requireEnv("BEACON_SESSION_SECRET"));
}

export async function signInviteJoinTicket(inviteId: string): Promise<string> {
  return new SignJWT({ inviteId })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuedAt()
    .setExpirationTime(`${JOIN_TICKET_TTL_SECONDS}s`)
    .sign(secretKey());
}

export async function readInviteJoinTicket(
  ticket: string | null,
): Promise<InviteJoinTicket | null> {
  if (!ticket) return null;
  try {
    const { payload } = await jwtVerify(ticket, secretKey(), {
      algorithms: ["HS256"],
    });
    return typeof payload.inviteId === "string"
      ? { inviteId: payload.inviteId }
      : null;
  } catch {
    return null;
  }
}
