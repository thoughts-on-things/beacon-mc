import "server-only";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionLite, type CurrentUser } from "./session";

export async function requireApprovedUser(): Promise<CurrentUser> {
  const me = await getCurrentUser();
  if (!me) redirect("/join");
  if (me.profile.status !== "approved") redirect("/pending");
  return me;
}

// Looser guard: any signed-in, non-revoked user, including pending. Used for
// the Vantage embed proxy so /pending can render the map as a backdrop while
// invitees wait for approval. Anonymous traffic still cannot hit Vantage.
// Uses the lightweight session check: the proxy fires this per tile and
// has no use for the full profile/avatar resolution.
export async function requireSession(): Promise<void> {
  const lite = await getSessionLite();
  if (!lite) redirect("/join");
  if (lite.status === "revoked") redirect("/pending");
}

export async function requireAdmin(): Promise<CurrentUser> {
  const me = await requireApprovedUser();
  if (me.profile.role !== "admin") redirect("/");
  return me;
}
