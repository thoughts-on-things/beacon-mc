# Auth and invite flow

Manual smoke checklist for the Atlas-brokered Minecraft login and invite flow.
Atlas owns Microsoft/Minecraft verification; each Beacon is a relying party that
receives a signed identity assertion and runs its own first-party sessions. See
[AUTH_BROKER.md](AUTH_BROKER.md) for the design.

## Expected states

- **Bootstrap admin**: while no admin exists, `admin-rpc` prints a one-time
  `/claim?token=...` URL at startup. Opening the latest URL sends the operator
  through Atlas (Microsoft → Xbox → Minecraft Services), stores the verified
  Minecraft username and UUID, then creates the first approved admin account.
  Restarting `admin-rpc` before claim rotates the URL.
- **Invited player**: a short code from `/admin/invites` is entered at
  `/join`. The invitee continues with Minecraft (via Atlas) and Beacon creates
  the account from the verified Minecraft Services identity. Profile lands
  `pending` unless the invite was set to auto-approve.
- **Public Atlas player**: a listed beacon whose Atlas profile has
  `joinPolicy=open` links visitors to `/auth/atlas/start?flow=public-join`.
  After Minecraft login, Beacon re-checks its Atlas management view and creates
  or promotes the local account as `approved` only if the listing is still
  active, listed, and open.
- **Approved player**: admin approval requires a verified Minecraft UUID, marks
  the user approved, and nudges the allowlist reconciler.
- **Revoked player**: dashboard access is blocked, app routes redirect to the
  inactive-access screen, and allowlist removal is attempted.

## Smoke checklist

1. Start the stack.

   ```sh
   beacon up
   beacon status
   ```

   The web app must have `BEACON_AUTH_ISSUER` (the Atlas that brokers login),
   `BEACON_AUTH_CLIENT_ID`, `BEACON_AUTH_CLIENT_SECRET`, `BEACON_SESSION_SECRET`,
   and `PUBLIC_APP_URL` configured. `beacon up` auto-registers the client (or run
   `beacon auth register`); confirm with `beacon auth status`. There is **no
   per-Beacon Microsoft app** — Atlas owns the single Microsoft OAuth app whose
   registered redirect URI is `<atlas>/auth/beacon/callback/microsoft`. The
   Beacon's redirect URI registered with Atlas is
   `<PUBLIC_APP_URL>/auth/atlas/callback`.

2. Bootstrap the admin.

   - Copy the `Claim admin` URL shown by the onboarding wizard or `beacon up`.
     If it is no longer visible, run `beacon logs admin-rpc` and use the
     latest `ADMIN CLAIM LINK`.
   - Open that `/claim?token=...` URL and continue with Minecraft. You are
     redirected to Atlas, sign in with the Microsoft account that owns your
     Minecraft Java profile, approve the consent screen (which names this
     Beacon and its domain), and land back on the dashboard as admin. Do not
     start at `/sign-in`; it is for an existing account.
   - Confirm `/admin/invites`, `/admin/people`, and `/admin/audit` load.

3. Invite a player.

  - From `/admin/invites`, create an invite code. Pick label, expiration, max
     uses, approval mode.
   - Copy the code. Confirm `invite.create` shows up in `/admin/audit`.
   - Open `/join` in a private window and enter the code.
   - Continue with Minecraft (Atlas round-trip + consent).
   - Confirm the player lands on `/pending` (or `/` if the invite was
     `auto_approve`).

4. Smoke public Atlas joining.

   - In `/admin/atlas`, enable **Directory listing**.
   - In `/admin/atlas/profile`, set **Join policy** to **Open · public login**
     and save.
   - Open the Atlas profile in a private window and use **Join server**.
   - Continue with Minecraft (Atlas round-trip + consent).
   - Confirm the player lands on `/` as approved, and `/admin/people` shows the
     account as approved. Revoked accounts must remain revoked instead of being
     re-approved.

5. Approve the player.

   - Open `/admin/people` as admin.
   - Approve the pending user.
   - Confirm the action succeeds and the user is approved.
   - Run `docker compose exec minecraft rcon-cli whitelist list` from the
     beacon directory. The username should be on the server's allowlist when
     MC is online.

6. Revoke the player.

   - Revoke from `/admin/people`.
   - Confirm the player can no longer reach `/`, `/map`, or admin routes.
   - Confirm `/pending` shows the inactive-access screen.

7. Revoke an invite code.

   - Create a fresh code from `/admin/invites`.
   - Revoke it before use.
   - Confirm `invite.revoke` shows up in `/admin/audit`.
   - Enter the code at `/join` and confirm the inactive-code error.

## Local development (no Azure app)

`just dev` runs the beacon stack with `BEACON_DEBUG_MENU=1`. The floating Debug
Menu signs in as seeded personas by minting a first-party session directly, so
every role and approval state is reachable without Minecraft login.

The generated dev env points the broker settings at a local Atlas on `:3100`
with the relying-party client `dev-beacon-client`. A local Atlas running in
dev-bypass mode replaces the Microsoft hop with a Minecraft-identity picker, so
the full broker protocol (consent → code → token → JWKS verify) runs without an
Azure app. Beacon Atlas is not part of this repository; `scripts/beacon-dev.sh`
accepts a hooks file (`BEACON_DEV_HOOKS`) that brings one up alongside the
stack.

## Launcher: the game session (separate from the broker)

The desktop launcher (`apps/launcher`) signs in with Microsoft **independently**
of the Atlas broker, by design:

- The **broker** identifies the *web* session: it brokers a Microsoft login and
  hands the Beacon an EdDSA-signed identity assertion, so the **Beacon** never
  touches Microsoft/Xbox/Minecraft tokens.
- The **launcher** mints the *game* session **client-side**: it needs the
  Minecraft Services access token to join an online-mode server (it becomes the
  game's `--accessToken`), which a server-side broker can't produce. So the
  launcher runs its own Microsoft sign-in and trades the token for a Minecraft
  session — a **public client with no secret**. The game-session token never
  leaves the launcher except to the game.

The same Microsoft account on both paths resolves to the **same Minecraft UUID**,
so a player approved on the web (reconciler whitelists their `mc_uuid`) is the
same identity the launched client joins as.

### Launcher → Beacon session (member-only manifests)

A beacon serves member-only loadout manifests (`/i/<id>/manifest.json`) and
`.mrpack` downloads to **approved members only**. The web app proves membership
with its session cookie; the launcher has none, so it links its own first-party
**launcher session** — the bearer-token sibling of `app_session`, scoped to the
same `user_profile`, revoked the same way. The link is **silent** (no second
sign-in): the launcher already has a Minecraft identity, so it reuses the broker.

1. `GET <beacon>/auth/launcher/start` → the Atlas issuer, this beacon's public
   `client_id`, and a one-time `nonce` (in a signed `attempt`).
2. `POST <issuer>/api/auth/beacon/launcher/assert` with the launcher's
   short-lived **Microsoft access token** → Atlas verifies it (Xbox → XSTS →
   Minecraft Services, the same exchange it runs for every web login) and signs
   the **same EdDSA identity assertion** the web token endpoint returns, scoped
   to `beacon:<client_id>` and carrying the nonce.
3. `POST <beacon>/auth/launcher/session` with the assertion → the Beacon verifies
   it against Atlas's JWKS (issuer, audience, expiry, nonce — exactly as the web
   callback does), resolves membership with the **same `completeAtlasAuth`** as a
   web sign-in, and for an approved member mints a launcher session token. A
   pending/revoked/non-member identity gets an honest status instead, not a
   session.

The launcher stores the session token in the OS keychain (per beacon origin) and
presents it as `Authorization: Bearer` on every manifest/download. It is
user-scoped (one link covers every loadout on that beacon) and re-checked against
`user_profile.status` on each read, so it never goes stale the way the old
per-loadout handoff token did — a rejected token just re-links, with no dead end.

**Token boundary:** the **Beacon still never sees any Microsoft/Xbox/Minecraft
token** — it only ever receives an Atlas-signed assertion. The launcher does now
present its short-lived Microsoft *access* token to **Atlas** (the broker), which
is the party that owns Minecraft verification and already handles these tokens
for every web login. Because the `beacon://play` host (and thus the `issuer` the
beacon advertises at `/auth/launcher/start`) is attacker-controllable, the
launcher validates that issuer against the Atlas it was built to trust
(`ATLAS_PUBLIC_URL`, plus loopback for local dev) **before** the token leaves —
so a crafted link can't redirect the token to an attacker's server (the Tauri
http capability is scoped to the same Atlas domains as a second guard). The
launcher's long-lived **refresh token still never leaves the OS keychain**, and
the game-session token still only ever reaches the game.

How the launcher's sign-in works:

- **Device-code flow** (`src-tauri/src/auth.rs`, public client on the `consumers`
  tenant): no embedded webview, no secret. The launcher shows a short user code
  + a verification URL; the user authorizes in their own browser; the launcher
  polls for the token. Scope `XboxLive.signin offline_access` (the broker drops
  `offline_access` because it keeps no token; the launcher keeps a refresh token
  to stay signed in).
- **Token storage**: the refresh token lives **only in the OS keychain** (never
  the webview). On launch the launcher silently mints a fresh Microsoft access
  token from it and trades it — via the shared
  `@thoughts-on-things/beacon-minecraft/minecraft-auth` exchange (Xbox Live → XSTS → Minecraft
  Services → profile) — for a `PlayerIdentity`. Expiry/revocation routes back to
  sign-in.
- **Setup**: the launcher reuses the **same Azure app as the broker** (already
  Mojang-approved for the Minecraft API, so no 403/review wait), built in via
  `VITE_MICROSOFT_CLIENT_ID` = that app's client id. The only delta on the app is
  enabling "Allow public client flows" for the device-code grant; `XboxLive.signin`
  is a runtime scope, not a registered permission. See `apps/launcher/README.md`.

Because the scheme is registered only from an installed bundle, test the real
flow with `just launcher-app` (not `tauri dev`). End-to-end: sign into the
Beacon web with a Microsoft account (broker → approved → reconciler whitelists
the `mc_uuid`) **and** sign into the launcher with the **same** account, then
Play → install → join. If the client boots but is kicked, check the whitelist
before suspecting auth — a valid session is still rejected unless the UUID is on
the allowlist.

## Guardrails

- Invite codes are stored as server-keyed hashes. The "rotate" admin action
  mints a new code and breaks the old one.
- The first-admin claim token is also stored hashed. Before an admin exists,
  restarting `admin-rpc` rotates it and prints the new usable URL.
- Used, expired, or revoked invites can't be redeemed. The join page shows a
  generic inactive-code error for those states.
- Open Atlas joining is gated by the beacon's live Atlas management record, not
  by a hidden invite code. Turning listing off, suspending the listing, or
  changing Join policy back to Gated blocks new public approvals.
- Minecraft UUIDs are unique across Beacon accounts. The visible Minecraft
  username comes from Minecraft Services (via the Atlas assertion), not from a
  Beacon form.
- Beacon never receives Microsoft, Xbox, or Minecraft tokens, and stores no
  password. Sessions are first-party: an opaque token in an HTTP-only cookie
  backed by a server-side `app_session` row (revocable, server-side expiry),
  signed/scoped to the Beacon domain.
- The Beacon verifies every assertion's issuer, audience (`beacon:<client_id>`),
  expiry, nonce, and EdDSA signature (against Atlas's published JWKS) before
  creating or updating any local identity.
- Revoked users keep a session only long enough to see the inactive-access
  screen and sign out.
