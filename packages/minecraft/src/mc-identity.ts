// Resolves a Minecraft username against Mojang's profile API. Shared by the
// web onboarding route ("is this you?" confirmation) and the admin-rpc
// allowlist reconciler (which uses the verdict to decide whether a name is
// genuinely invalid or just temporarily unverifiable).
//
// Three outcomes, never a thrown error:
//   - "found":      Mojang knows this account; `uuid` is the dashed form.
//   - "unknown":    Mojang answered authoritatively that there is no such
//                   premium account (200-without-id, 404, or 204). Normal for
//                   offline-mode servers and for typos alike — the caller
//                   decides what it means in context.
//   - "unverified": we couldn't reach a verdict (timeout, 429, 5xx, network).
//                   Transient; the caller should retry later, never treat the
//                   name as bad.
const MOJANG_PROFILE = "https://api.mojang.com/users/profiles/minecraft";
// A Java Edition account name (Mojang's rule). Only these can be looked up at
// Mojang or put on the vanilla allowlist by name.
export const MC_USERNAME_RE = /^[A-Za-z0-9_]{3,16}$/;

// Bedrock players who join through Geyser + Floodgate appear on the server
// under a prefixed name (Floodgate's default prefix is "."), capped at
// Minecraft's 16 characters including the prefix. "." can never start a Java
// name, so the prefix keeps the two namespaces apart.
//
// Any in-game player name: a Java name, or a Floodgate Bedrock name. A regex
// *source* so log and console parsers can embed it in larger patterns; anchor it
// yourself (or use MC_PLAYER_NAME_RE).
export const MC_PLAYER_NAME_PATTERN =
  String.raw`(?:\.[A-Za-z0-9_]{1,15}|[A-Za-z0-9_]{3,16})`;
export const MC_PLAYER_NAME_RE = new RegExp(`^${MC_PLAYER_NAME_PATTERN}$`);

// The console injection boundary: a name interpolated into a server command
// must be a single token of safe characters. Deliberately looser on length
// than MC_PLAYER_NAME_RE (legacy Java names can be shorter than 3), because
// its job is safety, not validity.
export const COMMAND_SAFE_PLAYER_NAME_RE = /^\.?[A-Za-z0-9_]{1,16}$/;
/** @deprecated Renamed to `COMMAND_SAFE_PLAYER_NAME_RE`. */
export const RCON_SAFE_PLAYER_NAME_RE = COMMAND_SAFE_PLAYER_NAME_RE;
const HEX_32_RE = /^[0-9a-f]{32}$/;
const DEFAULT_TIMEOUT_MS = 3000;

export type McIdentityResult =
  | { status: "found"; username: string; uuid: string }
  | { status: "unknown"; username: string }
  | { status: "unverified"; username: string };

export type McIdentityOptions = {
  // Injectable for tests; defaults to global fetch.
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export function dashUuid(raw: string): string {
  return [
    raw.slice(0, 8),
    raw.slice(8, 12),
    raw.slice(12, 16),
    raw.slice(16, 20),
    raw.slice(20),
  ].join("-");
}

export async function resolveMcIdentity(
  username: string,
  opts: McIdentityOptions = {},
): Promise<McIdentityResult> {
  const name = (username ?? "").trim();
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // Constrain before fetching so we can't be coerced into hitting an arbitrary
  // upstream path. A syntactically invalid name can't exist at Mojang, so it's
  // an authoritative "unknown".
  if (!MC_USERNAME_RE.test(name)) {
    return { status: "unknown", username: name };
  }

  try {
    const res = await fetchImpl(
      `${MOJANG_PROFILE}/${encodeURIComponent(name)}`,
      { signal: AbortSignal.timeout(timeoutMs) },
    );
    if (res.status === 200) {
      const data = (await res.json()) as { id?: string; name?: string };
      const id = data?.id?.toLowerCase() ?? "";
      if (HEX_32_RE.test(id)) {
        return { status: "found", username: data.name ?? name, uuid: dashUuid(id) };
      }
      return { status: "unknown", username: name };
    }
    // 404/204: Mojang has no such premium account. Authoritative.
    if (res.status === 404 || res.status === 204) {
      return { status: "unknown", username: name };
    }
    // 429 or 5xx: we couldn't check. Don't claim the name is bad.
    return { status: "unverified", username: name };
  } catch {
    return { status: "unverified", username: name };
  }
}
