"use server";

import { revalidatePath } from "next/cache";

import { requireApprovedUser } from "../auth-guards";
import { publicAppUrl } from "../atlas-auth";
import { mintVantagePairingLink } from "../map-client-pairing-core";
import { mapClientPairing } from "../map-client-pairing";
import {
  mintMapClientToken,
  revokeMapClientToken,
} from "../map-client-token";

// Minting and revoking a player's own desktop map connections.
//
// Both actions re-resolve the caller through `requireApprovedUser` rather than
// trusting anything in the form: the user id is never a field, so a post can
// only ever act on the poster's own connections, and a member who has been
// demoted since the page rendered cannot mint a fresh credential.

export type MintResult =
  | { ok: true; token: string; label: string | null }
  | { ok: false; error: string };

export type PairingLinkResult =
  | { ok: true; link: string }
  | { ok: false; error: string };

export async function createVantagePairingLink(
  _prev: PairingLinkResult | null,
  _formData: FormData,
): Promise<PairingLinkResult> {
  void _prev;
  void _formData;
  const me = await requireApprovedUser();
  try {
    const link = mintVantagePairingLink(publicAppUrl(), () =>
      mapClientPairing.create(me.session.user.id),
    );
    return { ok: true, link };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Couldn't start Vantage.",
    };
  }
}

export async function createMapClientToken(
  _prev: MintResult | null,
  formData: FormData,
): Promise<MintResult> {
  const me = await requireApprovedUser();
  const label = String(formData.get("label") ?? "").trim();

  try {
    const minted = mintMapClientToken(me.session.user.id, label || null);
    revalidatePath("/map/connect");
    // The only time the token exists in the clear. It is not stored anywhere
    // it could be shown again — the caller renders it once and says so.
    return { ok: true, token: minted.token, label: label || null };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "Couldn't create that connection.",
    };
  }
}

export type RevokeResult = { ok: boolean; error?: string };

export async function deleteMapClientToken(
  _prev: RevokeResult | null,
  formData: FormData,
): Promise<RevokeResult> {
  const me = await requireApprovedUser();
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return { ok: false, error: "Nothing to remove." };

  // Scoped to the owner inside the query, so a guessed id from another
  // player's list simply matches nothing.
  const removed = revokeMapClientToken(id, me.session.user.id);
  revalidatePath("/map/connect");
  return removed
    ? { ok: true }
    : { ok: false, error: "That connection was already gone." };
}
