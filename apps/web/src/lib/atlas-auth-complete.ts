import "server-only";

import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import {
  ADMIN_CLAIM_SETTINGS_KEY,
  adminExists,
  checkAdminClaimToken,
  hashAdminClaimToken,
  timingSafeHashEqual,
} from "@beacon/shared/admin-claim-service";
import type { VerifiedBeaconIdentity } from "@thoughts-on-things/beacon-minecraft/beacon-auth";
import { inviteLinks, inviteUses, settings, user, userProfile } from "@beacon/shared/db";
import { db } from "@/db/client";
import { inviteCredentialHashes } from "@/lib/invite-tokens";
import { activeInviteGate, joinInviteGate } from "@/lib/invite-policy";
import type { AtlasAuthFlow } from "@/lib/atlas-auth-flow";
import { getBeaconManagement } from "@/lib/atlas-management";
import { rpc } from "@/lib/rpc";
import { writeAudit } from "@/lib/audit";

// Completes a verified Atlas login. By the time this runs, Atlas has verified
// the Minecraft identity and Beacon has validated the assertion's signature,
// issuer, audience, and nonce. This module owns ONLY the local consequences:
// resolve-or-create the Beacon account and apply the claim/join gate. It does
// NOT set the session cookie — on success it returns `establishUserId` so the
// calling route handler can mint the session and set the cookie on its
// `NextResponse` (the reliable place to write cookies on a redirect). It never
// sees Microsoft/Xbox/Minecraft tokens.

export type AtlasAuthResult = {
  ok: boolean;
  redirectTo: string;
  /** When set, the route should mint a session for this user id and set the
   *  session cookie before redirecting. */
  establishUserId?: string;
  /** True only when this login just created the account (a first redemption of
   *  an invite/claim), false for a returning sign-in or a lost create race. The
   *  callback uses it to gate the one-time /welcome celebration so a returning
   *  member re-using a ticket link never sees an unearned "redeemed" climax. */
  isNew?: boolean;
};

type Identity = Pick<
  VerifiedBeaconIdentity,
  "mcUuid" | "mcUsername" | "subject" | "edition" | "xuid"
>;

export async function completeAtlasAuth(args: {
  flow: AtlasAuthFlow;
  inviteId?: string;
  token?: string;
  identity: Identity;
}): Promise<AtlasAuthResult> {
  const { flow, inviteId, token, identity } = args;

  // An account already exists for this verified Minecraft identity: this is a
  // returning sign-in regardless of which surface they came through.
  const existing = db
    .select({ userId: userProfile.userId, status: userProfile.status })
    .from(userProfile)
    .where(eq(userProfile.mcUuid, identity.mcUuid))
    .limit(1)
    .all()[0];

  if (existing) {
    const changed = syncIdentity(existing.userId, identity);
    if (existing.status === "approved") {
      if (changed) void nudgeAllowlist(existing.userId, "sign-in");
      return { ok: true, redirectTo: "/", establishUserId: existing.userId };
    }
    if (
      existing.status === "pending" &&
      (flow === "sign-in" || flow === "public-join")
    ) {
      const approved = await approveExistingOpenAccess(existing.userId);
      if (approved) return approved;
    }
    return { ok: true, redirectTo: "/pending", establishUserId: existing.userId };
  }

  if (flow === "claim") return completeClaim(token ?? "", identity);
  if (flow === "join") return completeJoin({ inviteId, token }, identity);
  if (flow === "public-join") return completeOpenAccess(identity, "public-join");
  // Plain sign-in creates an account only when Atlas says this beacon is open;
  // otherwise completeOpenAccess returns the ordinary no-account invite gate.
  return completeOpenAccess(identity, "sign-in");
}

type OpenAccessGate =
  | { ok: true }
  | { ok: false; reason: "public-join-unavailable" | "public-join-disabled" };

async function openAccessGate(): Promise<OpenAccessGate> {
  const view = await getBeaconManagement();
  if (!view) return { ok: false, reason: "public-join-unavailable" };
  if (!view.listed || view.status !== "active" || view.profile.joinPolicy !== "open") {
    return { ok: false, reason: "public-join-disabled" };
  }
  return { ok: true };
}

async function approveExistingOpenAccess(
  userId: string,
): Promise<AtlasAuthResult | null> {
  const gate = await openAccessGate();
  if (!gate.ok) return null;

  db.update(userProfile)
    .set({
      status: "approved",
      mcSyncStatus: "pending",
      mcSyncDetail: null,
      mcSyncCheckedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(userProfile.userId, userId))
    .run();

  void nudgeAllowlist(userId, "public-join");
  return { ok: true, redirectTo: "/", establishUserId: userId };
}

async function completeOpenAccess(
  identity: Identity,
  sourceFlow: "sign-in" | "public-join",
): Promise<AtlasAuthResult> {
  const gate = await openAccessGate();
  if (!gate.ok) {
    return sourceFlow === "public-join"
      ? fail("public-join", undefined, gate.reason)
      : fail("sign-in", undefined, "no-account");
  }

  const newUserId = randomUUID();
  let outcome: AtlasAuthResult | null = null;
  let nudgeUserId: string | null = null;

  try {
    db.transaction((tx) => {
      // Race guard: another request may have created this identity.
      const dup = tx
        .select({ userId: userProfile.userId, status: userProfile.status })
        .from(userProfile)
        .where(eq(userProfile.mcUuid, identity.mcUuid))
        .limit(1)
        .all()[0];
      if (dup) {
        if (dup.status === "pending") {
          markApproved(tx, dup.userId);
          nudgeUserId = dup.userId;
          outcome = { ok: true, redirectTo: "/", establishUserId: dup.userId };
          return;
        }
        outcome = {
          ok: true,
          redirectTo: dup.status === "approved" ? "/" : "/pending",
          establishUserId: dup.userId,
        };
        return;
      }

      insertAccount(tx, newUserId, identity, {
        role: "player",
        status: "approved",
      });
      nudgeUserId = newUserId;
    });
  } catch (err) {
    console.error(`[atlas-auth:${sourceFlow}] account creation failed:`, err);
    return fail(sourceFlow, undefined, "account-create-failed");
  }

  if (nudgeUserId) void nudgeAllowlist(nudgeUserId, "public-join");
  if (outcome) return outcome;
  return { ok: true, redirectTo: "/", establishUserId: newUserId, isNew: true };
}

function completeJoin(
  credential: { inviteId?: string; token?: string },
  identity: Identity,
): AtlasAuthResult {
  const hashes = credential.inviteId
    ? []
    : inviteCredentialHashes(credential.token ?? "");
  if (!credential.inviteId && hashes.length === 0) {
    return fail("join", credential.token, "missing-code");
  }

  const newUserId = randomUUID();
  let outcome: AtlasAuthResult | null = null;
  let autoApproved = false;

  try {
    db.transaction((tx) => {
      // Race guard: another request may have created this identity.
      const dup = tx
        .select({ userId: userProfile.userId, status: userProfile.status })
        .from(userProfile)
        .where(eq(userProfile.mcUuid, identity.mcUuid))
        .limit(1)
        .all()[0];
      if (dup) {
        outcome = {
          ok: true,
          redirectTo: dup.status === "approved" ? "/" : "/pending",
          establishUserId: dup.userId,
        };
        return;
      }

      const invite = credential.inviteId
        ? (tx
            .select()
            .from(inviteLinks)
            .where(eq(inviteLinks.id, credential.inviteId))
            .limit(1)
            .all()[0] ?? null)
        : (tx
            .select()
            .from(inviteLinks)
            .where(inArray(inviteLinks.credentialHash, hashes))
            .limit(1)
            .all()[0] ?? null);
      const gate = credential.inviteId
        ? activeInviteGate(invite)
        : joinInviteGate(credential.token ?? "", invite);
      if (!gate.ok) {
        outcome = fail("join", credential.token, gate.reason);
        return;
      }
      if (!invite) {
        outcome = fail("join", credential.token, "not-found");
        return;
      }

      autoApproved = invite.approvalMode === "auto_approve";

      const now = new Date();
      const updateResult = tx.update(inviteLinks)
        .set({ useCount: sql`${inviteLinks.useCount} + 1` })
        .where(
          and(
            eq(inviteLinks.id, invite.id),
            isNull(inviteLinks.revokedAt),
            sql`${inviteLinks.useCount} < ${inviteLinks.maxUses}`,
            or(isNull(inviteLinks.expiresAt), gt(inviteLinks.expiresAt, now)),
          ),
        )
        .run();
      if (updateResult.changes < 1) {
        outcome = fail("join", credential.token, "used");
        return;
      }

      insertAccount(tx, newUserId, identity, {
        role: "player",
        status: autoApproved ? "approved" : "pending",
      });
      tx.insert(inviteUses)
        .values({
          id: randomUUID(),
          inviteLinkId: invite.id,
          userId: newUserId,
          usedAt: new Date(),
        })
        .run();
    });
  } catch (err) {
    console.error("[atlas-auth:join] account creation failed:", err);
    return fail("join", credential.token, "account-create-failed");
  }

  if (outcome) return outcome;

  if (autoApproved) {
    // Attribute the reconcile to the newly approved member (matching the
    // open-access path), not the admin who created the invite — otherwise the
    // sync that adds THIS player to the allowlist is audited under the wrong
    // user.
    void nudgeAllowlist(newUserId, "join");
    return { ok: true, redirectTo: "/", establishUserId: newUserId, isNew: true };
  }
  return { ok: true, redirectTo: "/pending", establishUserId: newUserId, isNew: true };
}

function completeClaim(token: string, identity: Identity): AtlasAuthResult {
  if (!token) return fail("claim", token, "missing-token");
  if (adminExists(db)) return fail("claim", token, "already-claimed");
  const gate = checkAdminClaimToken(db, token);
  if (!gate.ok) return fail("claim", token, gate.reason);

  const tokenHash = hashAdminClaimToken(token);
  const newUserId = randomUUID();
  let outcome: AtlasAuthResult | null = null;
  let claimed = false;

  try {
    db.transaction((tx) => {
      const dup = tx
        .select({ userId: userProfile.userId, status: userProfile.status })
        .from(userProfile)
        .where(eq(userProfile.mcUuid, identity.mcUuid))
        .limit(1)
        .all()[0];
      if (dup) {
        outcome = {
          ok: true,
          redirectTo: dup.status === "approved" ? "/" : "/pending",
          establishUserId: dup.userId,
        };
        return;
      }

      // Re-check inside the tx that no admin exists and the token still matches.
      const adminRow = tx
        .select({ userId: userProfile.userId })
        .from(userProfile)
        .where(eq(userProfile.role, "admin"))
        .limit(1)
        .all();
      if (adminRow.length > 0) return;

      const claimRow = tx
        .select({ valueJson: settings.valueJson })
        .from(settings)
        .where(eq(settings.key, ADMIN_CLAIM_SETTINGS_KEY))
        .limit(1)
        .all()[0];
      if (!claimRow) return;
      try {
        const parsed = JSON.parse(claimRow.valueJson) as { tokenHash?: string };
        if (!parsed.tokenHash || !timingSafeHashEqual(parsed.tokenHash, tokenHash)) return;
      } catch {
        return;
      }

      insertAccount(tx, newUserId, identity, { role: "admin", status: "approved" });
      tx.delete(settings).where(eq(settings.key, ADMIN_CLAIM_SETTINGS_KEY)).run();
      claimed = true;
    });
  } catch (err) {
    console.error("[atlas-auth:claim] account creation failed:", err);
    return fail("claim", token, "account-create-failed");
  }

  if (outcome) return outcome;
  if (!claimed) return fail("claim", token, "already-claimed");

  const requestId = randomUUID();
  void nudgeAllowlist(newUserId, "claim", requestId);
  writeAudit({
    actorUserId: newUserId,
    verb: "admin.claim",
    args: { mcUsername: identity.mcUsername, mcUuid: identity.mcUuid },
    status: "ok",
    requestId,
  });
  return { ok: true, redirectTo: "/", establishUserId: newUserId, isNew: true };
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Insert a brand-new local account (user + profile) for a verified identity. */
function insertAccount(
  tx: Tx,
  userId: string,
  identity: Identity,
  membership: { role: "admin" | "player"; status: "approved" | "pending" },
): void {
  const now = new Date();
  tx.insert(user)
    .values({ id: userId, name: identity.mcUsername, createdAt: now, updatedAt: now })
    .run();
  tx.insert(userProfile)
    .values({
      userId,
      role: membership.role,
      status: membership.status,
      mcUsername: identity.mcUsername,
      mcUuid: identity.mcUuid,
      mcEdition: identity.edition,
      xuid: identity.xuid,
      atlasSubject: identity.subject,
      verifiedAt: now,
      mcSyncStatus: "pending",
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

function markApproved(tx: Tx, userId: string): void {
  tx.update(userProfile)
    .set({
      status: "approved",
      mcSyncStatus: "pending",
      mcSyncDetail: null,
      mcSyncCheckedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(userProfile.userId, userId))
    .run();
}

/** Refresh a returning account's verified identity. Returns true if the
 *  Minecraft name/UUID/edition changed (so the allowlist may need a re-sync). */
function syncIdentity(userId: string, identity: Identity): boolean {
  let changed = false;
  db.transaction((tx) => {
    const current = tx
      .select({
        mcUsername: userProfile.mcUsername,
        mcUuid: userProfile.mcUuid,
        mcEdition: userProfile.mcEdition,
      })
      .from(userProfile)
      .where(eq(userProfile.userId, userId))
      .limit(1)
      .all()[0];
    changed =
      current?.mcUsername !== identity.mcUsername ||
      current?.mcUuid !== identity.mcUuid ||
      current?.mcEdition !== identity.edition;

    tx.update(userProfile)
      .set({
        mcUsername: identity.mcUsername,
        mcUuid: identity.mcUuid,
        mcEdition: identity.edition,
        xuid: identity.xuid,
        atlasSubject: identity.subject,
        verifiedAt: new Date(),
        ...(changed
          ? { mcSyncStatus: "pending" as const, mcSyncDetail: null, mcSyncCheckedAt: null }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(userProfile.userId, userId))
      .run();
    tx.update(user)
      .set({ name: identity.mcUsername, updatedAt: new Date() })
      .where(eq(user.id, userId))
      .run();
  });
  return changed;
}

async function nudgeAllowlist(
  actingUserId: string,
  source: string,
  requestId = randomUUID(),
): Promise<void> {
  try {
    await rpc.call("allowlist.reconcile", {}, { userId: actingUserId, requestId });
  } catch (err) {
    console.warn(
      `[atlas-auth:${source}] allowlist.reconcile deferred: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

function fail(
  flow: AtlasAuthFlow,
  token: string | undefined,
  error: string,
): AtlasAuthResult {
  const base =
    flow === "claim"
      ? `/claim${token ? `?token=${encodeURIComponent(token)}` : ""}`
      : flow === "public-join"
        ? "/sign-in"
      : flow === "join"
        ? `/join${token ? `?token=${encodeURIComponent(token)}` : ""}`
        : "/sign-in";
  const sep = base.includes("?") ? "&" : "?";
  return { ok: false, redirectTo: `${base}${sep}error=${encodeURIComponent(error)}` };
}
