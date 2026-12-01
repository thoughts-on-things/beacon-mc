import { dashUuid } from "./mc-identity.js";
import {
  floodgatePlayerName,
  floodgateUuidFromXuid,
  isValidXuid,
} from "./floodgate.js";

// The second half of Minecraft client auth: a Microsoft access token (scope
// `XboxLive.signin`) → Xbox Live → XSTS → Minecraft Services → the player's
// profile. Pure aside from the injected `fetchImpl`, so it unit-tests with no
// network and runs the same in three hosts: the Atlas broker (Node, server),
// the launcher (Tauri webview, over the CORS-exempt http plugin), and a future
// `beacon play` CLI (Node). The Microsoft *sign-in* that mints the access token
// differs per host (the broker uses the confidential auth-code flow; the
// launcher the public device-code flow) — only this exchange is shared.
//
// Two entry points over the same flow:
//   - `getMinecraftSession` returns the profile AND the Minecraft Services
//     access token (the game's `--accessToken`, used to join online-mode
//     servers). The launcher needs the token to build the launch command.
//   - `getMinecraftProfileFromMicrosoftAccessToken` returns just the profile —
//     the broker only verifies identity, so it discards the token.
//
// The Minecraft Services access token is the game session credential: never log
// it, and never send it anywhere but the launched game.
//
// `resolveMinecraftIdentity` (broker only) adds the Bedrock path: when the
// account owns no Java profile and the beacon accepts Bedrock players, a second
// XSTS authorization for Xbox Live itself yields the XUID and gamertag, from
// which Floodgate's UUID and in-game name follow.

const XBL_AUTH_URL = "https://user.auth.xboxlive.com/user/authenticate";
const XSTS_AUTH_URL = "https://xsts.auth.xboxlive.com/xsts/authorize";
const MC_LOGIN_URL =
  "https://api.minecraftservices.com/authentication/login_with_xbox";
const MC_PROFILE_URL = "https://api.minecraftservices.com/minecraft/profile";
const XSTS_MINECRAFT_RP = "rp://api.minecraftservices.com/";
// Xbox Live's own relying party: its XSTS token carries the user's XUID (`xid`)
// and gamertag (`gtg`) in the display claims.
const XSTS_XBOX_LIVE_RP = "http://xboxlive.com";

export type MinecraftProfile = {
  id: string;
  uuid: string;
  name: string;
};

/** A verified identity the broker can assert: a Java profile, or a Bedrock
 *  player as Floodgate will admit them. */
export type MinecraftIdentity =
  | { edition: "java"; uuid: string; name: string }
  | {
      edition: "bedrock";
      /** Floodgate UUID (`00000000-0000-0000-<xuid hex>`). */
      uuid: string;
      /** Floodgate in-game name (`.Gamertag`). */
      name: string;
      xuid: string;
      gamertag: string;
    };

/** A full Minecraft session: the verified profile plus the Minecraft Services
 *  access token the game needs to join online-mode servers. */
export type MinecraftSession = {
  profile: MinecraftProfile;
  /** Minecraft Services access token (the game's `--accessToken`). Short-lived;
   *  the launcher re-mints it each launch from the stored refresh token. */
  accessToken: string;
};

export type MinecraftAuthErrorCode =
  | "xbox-auth-failed"
  | "xsts-auth-failed"
  | "xsts-no-xbox-account"
  | "xsts-region-unavailable"
  | "xsts-adult-verification"
  | "xsts-child-account"
  | "xsts-account-banned"
  | "minecraft-token-failed"
  | "minecraft-profile-missing"
  | "minecraft-profile-failed"
  | "xbox-profile-failed";

export class MinecraftAuthError extends Error {
  constructor(
    readonly code: MinecraftAuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "MinecraftAuthError";
  }
}

type XboxAuthResponse = {
  Token?: string;
  DisplayClaims?: { xui?: Array<{ uhs?: string; xid?: string; gtg?: string }> };
};

/** XSTS denies authorization with a 401 carrying an `XErr` code that says *why*
 *  the Microsoft account can't get an Xbox token — the actionable failure
 *  shapes. The numbers are stable, well-documented Xbox Live error codes. */
type XstsErrorResponse = {
  XErr?: number;
  Message?: string;
  Redirect?: string;
};

const XSTS_XERR: Record<
  number,
  { code: MinecraftAuthErrorCode; message: string }
> = {
  2148916227: {
    code: "xsts-account-banned",
    message: "This Microsoft account is banned from Xbox.",
  },
  2148916233: {
    code: "xsts-no-xbox-account",
    message:
      "This Microsoft account has no Xbox profile. Sign in at minecraft.net once to create one, then try again.",
  },
  2148916235: {
    code: "xsts-region-unavailable",
    message: "Xbox Live is not available in this account's region.",
  },
  2148916236: {
    code: "xsts-adult-verification",
    message: "This account needs adult verification before it can play.",
  },
  2148916237: {
    code: "xsts-adult-verification",
    message: "This account needs adult verification before it can play.",
  },
  2148916238: {
    code: "xsts-child-account",
    message:
      "This account is registered to a child and must be added to a Microsoft Family by an adult before it can play.",
  },
};

type MinecraftLoginResponse = {
  access_token?: string;
};

type MinecraftProfileResponse = {
  id?: string;
  name?: string;
};

/**
 * Exchange a Microsoft access token for a full Minecraft session (profile +
 * Minecraft Services access token). Throws a `MinecraftAuthError` with a
 * specific code for each known failure shape.
 */
export async function getMinecraftSession(
  microsoftAccessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MinecraftSession> {
  const xblToken = await authenticateXboxLive(fetchImpl, microsoftAccessToken);
  return getJavaSession(fetchImpl, xblToken);
}

/**
 * The broker's identity resolution. A Java profile always wins; when the
 * account has none and `acceptBedrock` is set (the beacon runs crossplay), the
 * account is resolved as a Bedrock player instead. Any other failure,
 * including a transient Minecraft Services error, is thrown as-is so a Java
 * owner is never mistaken for a Bedrock-only player.
 */
export async function resolveMinecraftIdentity(
  microsoftAccessToken: string,
  opts: { acceptBedrock: boolean },
  fetchImpl: typeof fetch = fetch,
): Promise<MinecraftIdentity> {
  const xblToken = await authenticateXboxLive(fetchImpl, microsoftAccessToken);
  try {
    const { profile } = await getJavaSession(fetchImpl, xblToken);
    return { edition: "java", uuid: profile.uuid, name: profile.name };
  } catch (err) {
    if (
      !opts.acceptBedrock ||
      !(err instanceof MinecraftAuthError) ||
      err.code !== "minecraft-profile-missing"
    ) {
      throw err;
    }
  }
  const { xuid, gamertag } = await getXboxProfile(fetchImpl, xblToken);
  return {
    edition: "bedrock",
    uuid: floodgateUuidFromXuid(xuid),
    name: floodgatePlayerName(gamertag),
    xuid,
    gamertag,
  };
}

/** Step 1: trade the Microsoft RPS ticket for an Xbox Live user token. */
async function authenticateXboxLive(
  fetchImpl: typeof fetch,
  microsoftAccessToken: string,
): Promise<string> {
  const xbl = await postJson<XboxAuthResponse>(
    fetchImpl,
    XBL_AUTH_URL,
    {
      Properties: {
        AuthMethod: "RPS",
        SiteName: "user.auth.xboxlive.com",
        RpsTicket: `d=${microsoftAccessToken}`,
      },
      RelyingParty: "http://auth.xboxlive.com",
      TokenType: "JWT",
    },
    "xbox-auth-failed",
  );
  if (!xbl.Token) {
    throw new MinecraftAuthError("xbox-auth-failed", "Xbox auth returned no token");
  }
  return xbl.Token;
}

/** Steps 2-4: XSTS for Minecraft Services, the session token, the profile. */
async function getJavaSession(
  fetchImpl: typeof fetch,
  xblToken: string,
): Promise<MinecraftSession> {
  // 2. XSTS: authorize that XBL token for Minecraft Services. A 401 here carries
  //    an `XErr` explaining the actionable failure (no Xbox account, child
  //    account, banned, region) — decode it rather than reporting a bare 401.
  const xsts = await authorizeXsts(fetchImpl, xblToken, XSTS_MINECRAFT_RP);
  const xstsToken = xsts.Token;
  const userHash = xsts.DisplayClaims?.xui?.[0]?.uhs;
  if (!xstsToken || !userHash) {
    throw new MinecraftAuthError(
      "xsts-auth-failed",
      "XSTS auth returned no token or user hash",
    );
  }

  // 3. Minecraft Services: the XSTS token + user hash mint a Minecraft session
  //    token. This is the game's `--accessToken`.
  const mcLogin = await postJson<MinecraftLoginResponse>(
    fetchImpl,
    MC_LOGIN_URL,
    { identityToken: `XBL3.0 x=${userHash};${xstsToken}` },
    "minecraft-token-failed",
  );
  if (!mcLogin.access_token) {
    throw new MinecraftAuthError(
      "minecraft-token-failed",
      "Minecraft services returned no access token",
    );
  }

  // 4. Profile: the verified username + UUID. A 404 means this account owns no
  //    Minecraft Java profile (never bought/redeemed the game).
  const profile = await getProfile(fetchImpl, mcLogin.access_token);
  return { profile, accessToken: mcLogin.access_token };
}

/** The Bedrock path: XSTS for Xbox Live itself, whose display claims carry the
 *  account's XUID and gamertag. */
async function getXboxProfile(
  fetchImpl: typeof fetch,
  xblToken: string,
): Promise<{ xuid: string; gamertag: string }> {
  const xsts = await authorizeXsts(fetchImpl, xblToken, XSTS_XBOX_LIVE_RP);
  const claims = xsts.DisplayClaims?.xui?.[0];
  const xuid = claims?.xid?.trim() ?? "";
  const gamertag = claims?.gtg?.trim() ?? "";
  if (!isValidXuid(xuid) || !gamertag) {
    throw new MinecraftAuthError(
      "xbox-profile-failed",
      "Xbox Live returned no XUID or gamertag",
    );
  }
  return { xuid, gamertag };
}

/**
 * Exchange a Microsoft access token for the verified Minecraft profile only
 * (used by the Atlas broker, which discards the session token after verifying
 * identity). A thin wrapper over {@link getMinecraftSession}.
 */
export async function getMinecraftProfileFromMicrosoftAccessToken(
  microsoftAccessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MinecraftProfile> {
  const { profile } = await getMinecraftSession(microsoftAccessToken, fetchImpl);
  return profile;
}

/** POST the XSTS authorize request, decoding the `XErr` failure shapes. */
async function authorizeXsts(
  fetchImpl: typeof fetch,
  xblToken: string,
  relyingParty: string,
): Promise<XboxAuthResponse> {
  const res = await fetchImpl(XSTS_AUTH_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      Properties: { SandboxId: "RETAIL", UserTokens: [xblToken] },
      RelyingParty: relyingParty,
      TokenType: "JWT",
    }),
  });

  if (res.status === 401) {
    let body: XstsErrorResponse | null = null;
    try {
      body = (await res.json()) as XstsErrorResponse;
    } catch {
      /* non-JSON body */
    }
    const mapped = body?.XErr != null ? XSTS_XERR[body.XErr] : undefined;
    if (mapped) {
      throw new MinecraftAuthError(mapped.code, mapped.message);
    }
    throw new MinecraftAuthError(
      "xsts-auth-failed",
      `XSTS authorization denied${body?.XErr != null ? ` (XErr ${body.XErr})` : ""}`,
    );
  }
  if (!res.ok) {
    throw new MinecraftAuthError(
      "xsts-auth-failed",
      `XSTS auth failed: ${res.status}`,
    );
  }
  return (await res.json()) as XboxAuthResponse;
}

/** Fetch the Minecraft Java profile, distinguishing "no profile" (404) from a
 *  transport failure and a malformed body. */
async function getProfile(
  fetchImpl: typeof fetch,
  minecraftAccessToken: string,
): Promise<MinecraftProfile> {
  const res = await fetchImpl(MC_PROFILE_URL, {
    headers: { authorization: `Bearer ${minecraftAccessToken}` },
  });
  if (res.status === 404) {
    throw new MinecraftAuthError(
      "minecraft-profile-missing",
      "This Microsoft account has no Minecraft Java profile",
    );
  }
  if (!res.ok) {
    throw new MinecraftAuthError(
      "minecraft-profile-failed",
      `Minecraft profile request failed: ${res.status}`,
    );
  }
  const profile = (await res.json()) as MinecraftProfileResponse;
  if (!profile.id || !/^[0-9a-fA-F]{32}$/.test(profile.id) || !profile.name) {
    throw new MinecraftAuthError(
      "minecraft-profile-failed",
      "Minecraft profile response was missing id or name",
    );
  }
  const id = profile.id.toLowerCase();
  return { id, uuid: dashUuid(id), name: profile.name };
}

async function postJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  body: unknown,
  errorCode: MinecraftAuthErrorCode,
): Promise<T> {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    // Capture the response body — Xbox/XSTS/Minecraft Services put the real
    // reason there (e.g. an `XErr` code, or a Minecraft entitlement error), not
    // in the status alone. Truncated so a hostile/huge body can't blow up logs.
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 400).replace(/\s+/g, " ").trim();
    } catch {
      /* body unreadable */
    }
    throw new MinecraftAuthError(
      errorCode,
      `${url} failed: ${res.status}${detail ? ` — ${detail}` : ""}`,
    );
  }
  return (await res.json()) as T;
}
