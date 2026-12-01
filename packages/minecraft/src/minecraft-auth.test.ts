import assert from "node:assert/strict";
import { test } from "node:test";

import {
  getMinecraftProfileFromMicrosoftAccessToken,
  getMinecraftSession,
  MinecraftAuthError,
  resolveMinecraftIdentity,
  type MinecraftAuthErrorCode,
} from "./minecraft-auth.js";

const MC_UUID_PLAIN = "069a79f444e94726a5befca90e38aaf5";
const MC_UUID_DASHED = "069a79f4-44e9-4726-a5be-fca90e38aaf5";

/** A Response-like stub: just the bits the exchange reads (`ok`/`status`/
 *  `json`/`text`). Keyed by URL substring; each route gives a status + body. */
type Route = { status: number; body: unknown };

function stubFetch(routes: Record<string, Route>) {
  const calls: string[] = [];
  const impl = (async (url: string) => {
    calls.push(url);
    const key = Object.keys(routes).find((frag) => url.includes(frag));
    const route = key ? routes[key]! : { status: 404, body: {} };
    return {
      ok: route.status >= 200 && route.status < 300,
      status: route.status,
      json: async () => route.body,
      text: async () => JSON.stringify(route.body),
    } as Response;
  }) as unknown as typeof fetch;
  return Object.assign(impl, { calls });
}

/** Routes for a fully-successful exchange; override individual legs per test. */
function happyRoutes(overrides: Partial<Record<string, Route>> = {}) {
  return {
    "user.auth.xboxlive.com": { status: 200, body: { Token: "xbl-token" } },
    "xsts.auth.xboxlive.com": {
      status: 200,
      body: { Token: "xsts-token", DisplayClaims: { xui: [{ uhs: "userhash" }] } },
    },
    "login_with_xbox": { status: 200, body: { access_token: "mc-access-token" } },
    "minecraft/profile": {
      status: 200,
      body: { id: MC_UUID_PLAIN, name: "Notch" },
    },
    ...overrides,
  } as Record<string, Route>;
}

async function expectAuthError(
  fn: () => Promise<unknown>,
  code: MinecraftAuthErrorCode,
): Promise<void> {
  await assert.rejects(fn, (err: unknown) => {
    assert.ok(err instanceof MinecraftAuthError, `expected MinecraftAuthError, got ${err}`);
    assert.equal(err.code, code);
    return true;
  });
}

test("getMinecraftSession returns the profile and the Minecraft access token", async () => {
  const fetchImpl = stubFetch(happyRoutes());
  const session = await getMinecraftSession("ms-access-token", fetchImpl);
  assert.deepEqual(session.profile, {
    id: MC_UUID_PLAIN,
    uuid: MC_UUID_DASHED,
    name: "Notch",
  });
  assert.equal(session.accessToken, "mc-access-token");
});

test("getMinecraftProfileFromMicrosoftAccessToken returns just the profile (broker path)", async () => {
  const fetchImpl = stubFetch(happyRoutes());
  const profile = await getMinecraftProfileFromMicrosoftAccessToken(
    "ms-access-token",
    fetchImpl,
  );
  assert.deepEqual(profile, { id: MC_UUID_PLAIN, uuid: MC_UUID_DASHED, name: "Notch" });
});

test("uppercase profile id is normalized to a lowercase dashed uuid", async () => {
  const fetchImpl = stubFetch(
    happyRoutes({
      "minecraft/profile": {
        status: 200,
        body: { id: MC_UUID_PLAIN.toUpperCase(), name: "Notch" },
      },
    }),
  );
  const { profile } = await getMinecraftSession("ms-access-token", fetchImpl);
  assert.equal(profile.id, MC_UUID_PLAIN);
  assert.equal(profile.uuid, MC_UUID_DASHED);
});

test("a failed Xbox Live auth surfaces xbox-auth-failed", async () => {
  const fetchImpl = stubFetch(
    happyRoutes({ "user.auth.xboxlive.com": { status: 500, body: {} } }),
  );
  await expectAuthError(() => getMinecraftSession("ms", fetchImpl), "xbox-auth-failed");
});

test("XSTS XErr 2148916233 maps to xsts-no-xbox-account", async () => {
  const fetchImpl = stubFetch(
    happyRoutes({
      "xsts.auth.xboxlive.com": { status: 401, body: { XErr: 2148916233 } },
    }),
  );
  await expectAuthError(() => getMinecraftSession("ms", fetchImpl), "xsts-no-xbox-account");
});

test("XSTS XErr 2148916238 maps to xsts-child-account", async () => {
  const fetchImpl = stubFetch(
    happyRoutes({
      "xsts.auth.xboxlive.com": {
        status: 401,
        body: { XErr: 2148916238, Redirect: "https://start.ui.xboxlive.com/AddChildToFamily" },
      },
    }),
  );
  await expectAuthError(() => getMinecraftSession("ms", fetchImpl), "xsts-child-account");
});

test("XSTS XErr 2148916227 maps to xsts-account-banned", async () => {
  const fetchImpl = stubFetch(
    happyRoutes({ "xsts.auth.xboxlive.com": { status: 401, body: { XErr: 2148916227 } } }),
  );
  await expectAuthError(() => getMinecraftSession("ms", fetchImpl), "xsts-account-banned");
});

test("an unrecognized XSTS 401 falls back to xsts-auth-failed", async () => {
  const fetchImpl = stubFetch(
    happyRoutes({ "xsts.auth.xboxlive.com": { status: 401, body: { XErr: 999999 } } }),
  );
  await expectAuthError(() => getMinecraftSession("ms", fetchImpl), "xsts-auth-failed");
});

test("a 404 from the profile endpoint means the account owns no Minecraft", async () => {
  const fetchImpl = stubFetch(
    happyRoutes({ "minecraft/profile": { status: 404, body: {} } }),
  );
  await expectAuthError(
    () => getMinecraftSession("ms", fetchImpl),
    "minecraft-profile-missing",
  );
});

test("a malformed profile body is rejected as minecraft-profile-failed", async () => {
  const fetchImpl = stubFetch(
    happyRoutes({ "minecraft/profile": { status: 200, body: { name: "Notch" } } }),
  );
  await expectAuthError(
    () => getMinecraftSession("ms", fetchImpl),
    "minecraft-profile-failed",
  );
});

test("a missing Minecraft access token surfaces minecraft-token-failed", async () => {
  const fetchImpl = stubFetch(
    happyRoutes({ "login_with_xbox": { status: 200, body: {} } }),
  );
  await expectAuthError(
    () => getMinecraftSession("ms", fetchImpl),
    "minecraft-token-failed",
  );
});

// ── resolveMinecraftIdentity (broker: Java, or Bedrock via Floodgate) ──────

/** Like stubFetch, but XSTS answers per relying party, and request bodies are
 *  recorded so a test can see which relying parties were asked for. */
function editionFetch(opts: { javaProfile: Route; xboxLive?: Route }) {
  const relyingParties: string[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    let route: Route;
    if (url.includes("user.auth.xboxlive.com")) {
      route = { status: 200, body: { Token: "xbl-token" } };
    } else if (url.includes("xsts.auth.xboxlive.com")) {
      const rp = JSON.parse(String(init?.body ?? "{}")).RelyingParty as string;
      relyingParties.push(rp);
      route =
        rp === "http://xboxlive.com"
          ? (opts.xboxLive ?? { status: 500, body: {} })
          : {
              status: 200,
              body: { Token: "xsts-token", DisplayClaims: { xui: [{ uhs: "userhash" }] } },
            };
    } else if (url.includes("login_with_xbox")) {
      route = { status: 200, body: { access_token: "mc-access-token" } };
    } else {
      route = opts.javaProfile;
    }
    return {
      ok: route.status >= 200 && route.status < 300,
      status: route.status,
      json: async () => route.body,
      text: async () => JSON.stringify(route.body),
    } as Response;
  }) as unknown as typeof fetch;
  return Object.assign(impl, { relyingParties });
}

const XBOX_LIVE_OK: Route = {
  status: 200,
  body: {
    Token: "xbl-xsts",
    DisplayClaims: { xui: [{ uhs: "userhash", xid: "2535405290989773", gtg: "Cool Gamer" }] },
  },
};

test("a Java owner resolves as Java even when Bedrock is accepted", async () => {
  const fetchImpl = editionFetch({
    javaProfile: { status: 200, body: { id: MC_UUID_PLAIN, name: "Notch" } },
    xboxLive: XBOX_LIVE_OK,
  });
  const identity = await resolveMinecraftIdentity("ms", { acceptBedrock: true }, fetchImpl);
  assert.deepEqual(identity, { edition: "java", uuid: MC_UUID_DASHED, name: "Notch" });
  assert.deepEqual(fetchImpl.relyingParties, ["rp://api.minecraftservices.com/"]);
});

test("no Java profile + Bedrock accepted resolves the Floodgate identity", async () => {
  const fetchImpl = editionFetch({
    javaProfile: { status: 404, body: {} },
    xboxLive: XBOX_LIVE_OK,
  });
  const identity = await resolveMinecraftIdentity("ms", { acceptBedrock: true }, fetchImpl);
  assert.deepEqual(identity, {
    edition: "bedrock",
    uuid: "00000000-0000-0000-0009-01f00bbb28cd",
    name: ".Cool_Gamer",
    xuid: "2535405290989773",
    gamertag: "Cool Gamer",
  });
  assert.deepEqual(fetchImpl.relyingParties, [
    "rp://api.minecraftservices.com/",
    "http://xboxlive.com",
  ]);
});

test("no Java profile without Bedrock accepted stays minecraft-profile-missing", async () => {
  const fetchImpl = editionFetch({
    javaProfile: { status: 404, body: {} },
    xboxLive: XBOX_LIVE_OK,
  });
  await expectAuthError(
    () => resolveMinecraftIdentity("ms", { acceptBedrock: false }, fetchImpl),
    "minecraft-profile-missing",
  );
  assert.deepEqual(fetchImpl.relyingParties, ["rp://api.minecraftservices.com/"]);
});

test("a transient profile failure never falls back to Bedrock", async () => {
  const fetchImpl = editionFetch({
    javaProfile: { status: 503, body: {} },
    xboxLive: XBOX_LIVE_OK,
  });
  await expectAuthError(
    () => resolveMinecraftIdentity("ms", { acceptBedrock: true }, fetchImpl),
    "minecraft-profile-failed",
  );
});

test("Xbox Live claims without an XUID surface xbox-profile-failed", async () => {
  const fetchImpl = editionFetch({
    javaProfile: { status: 404, body: {} },
    xboxLive: {
      status: 200,
      body: { Token: "t", DisplayClaims: { xui: [{ uhs: "userhash", gtg: "Cool Gamer" }] } },
    },
  });
  await expectAuthError(
    () => resolveMinecraftIdentity("ms", { acceptBedrock: true }, fetchImpl),
    "xbox-profile-failed",
  );
});
