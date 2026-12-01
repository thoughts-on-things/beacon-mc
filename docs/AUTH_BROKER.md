# Atlas auth broker

How Minecraft login works for a beacon. This is the contract between a beacon
(the relying party, implemented in this repository) and Beacon Atlas (the
broker, run at `beacon-mc.io`). See [AUTH_FLOW.md](AUTH_FLOW.md) for the
user-visible states and the smoke checklist.

Beacon should not require every self-hosted operator to create a Microsoft app,
client secret, or domain association file. Atlas should own Microsoft/Minecraft
verification, while each Beacon remains the authority for local membership,
roles, approvals, sessions, audit, and allowlist sync.

There is no username/password login and no per-beacon Microsoft credential
path.

## Goals

- Minecraft login works on custom domains, Tailscale URLs, and local networks.
- Operators do not configure Microsoft OAuth.
- Atlas never decides who is allowed into a Beacon.
- Beacon never receives Microsoft, Xbox, or Minecraft access tokens.
- Beacon stores only verified Minecraft identity and local membership state.
- Existing Beacon sessions keep working if Atlas is temporarily unavailable.
- The flow is explicit enough for users to trust the redirect to Atlas.

## Non-goals

- Atlas has no operator accounts; nothing on Atlas becomes a Beacon account.
- Atlas does not host Beacon sessions.
- Atlas does not approve members, grant admin, or manage allowlists.
- Beacon does not keep username/password auth as a production fallback.
- Public joining is still a Beacon-owned decision: Atlas exposes the listing's
  `joinPolicy`, but Beacon re-checks that policy before creating or approving a
  local account.

## Ownership model

Atlas owns:

- Microsoft OAuth app and client secret.
- Domain association for `beacon-mc.io`.
- Microsoft/Xbox/Minecraft token exchange.
- Verified Minecraft identity assertions for Beacons.
- Relying-party client registration for Beacon instances.

Each Beacon owns:

- Local session cookies.
- Admin claim.
- Invite codes and invite usage.
- Public-open access decisions based on its current Atlas listing profile.
- User roles and approval status.
- Audit log.
- Minecraft allowlist reconciliation.

## User login flow

```mermaid
sequenceDiagram
    autonumber
    actor U as Player (browser)
    participant B as Beacon (web)
    participant A as Beacon Atlas
    participant M as Microsoft, Xbox Live,<br/>Minecraft Services

    U->>B: Continue with Minecraft
    B->>B: Create login attempt (state, nonce, PKCE)
    B-->>U: Redirect to /auth/beacon/start
    U->>A: client_id, redirect_uri, state, nonce, code_challenge
    A->>A: Validate client and exact redirect URI
    A->>M: Microsoft login, then Xbox and Minecraft token exchange
    M-->>A: Verified Minecraft profile
    A-->>U: Consent screen naming the Beacon and domain
    U->>A: Approve
    A-->>U: Redirect to /auth/atlas/callback?code&state
    U->>B: code, state
    B->>A: POST /api/auth/beacon/token (code, PKCE verifier, client secret)
    A-->>B: Signed identity assertion (mc_uuid, mc_username)
    B->>B: Verify issuer, audience, expiry, nonce, signature
    B-->>U: Session cookie, then claim, join or sign-in completes
```

Step by step:

1. A user opens a Beacon, such as `https://friends.example.com` or a Tailscale
   URL.
2. The user clicks `Continue with Minecraft`.
3. Beacon creates a login attempt with `state`, `nonce`, and PKCE verifier.
4. Beacon redirects the browser to Atlas:

   ```text
   https://beacon-mc.io/auth/beacon/start?client_id=...&redirect_uri=...&state=...&nonce=...&code_challenge=...
   ```

5. Atlas validates the Beacon client and exact redirect URI.
6. Atlas sends the user through Microsoft login.
7. Atlas exchanges the Microsoft token through Xbox Live and Minecraft
   Services.
8. Atlas shows a consent screen naming the target Beacon and domain.
9. Atlas redirects the browser back to Beacon:

   ```text
   https://friends.example.com/auth/atlas/callback?code=...&state=...
   ```

10. Beacon validates `state`, then exchanges the short-lived one-time code with
    Atlas from the server.
11. Atlas returns a signed identity assertion containing the verified Minecraft
    UUID and username.
12. Beacon validates issuer, audience, expiry, nonce, and signature.
13. Beacon creates or updates the local identity/profile, then completes the
    original claim, join, or sign-in flow.

Atlas does not need inbound network access to the Beacon. The browser returns
to the Beacon URL, and Beacon only needs outbound access to `beacon-mc.io`.

## Beacon registration

Beacon registration should be automatic through the CLI and not exposed as a
Microsoft setup step.

During `beacon init` or first `beacon up`, the CLI registers the Beacon with
Atlas and writes:

```text
BEACON_AUTH_ISSUER=https://beacon-mc.io
BEACON_AUTH_CLIENT_ID=...
BEACON_AUTH_CLIENT_SECRET=...
PUBLIC_APP_URL=https://friends.example.com
```

Atlas stores one `beacons` row (the registration credential and the directory
listing are the same record):

- Client ID.
- Hashed client secret.
- Display name.
- Exact allowed redirect URIs.
- The directory listing (private by default; `listed` toggle + profile).
- Creation and rotation timestamps.

If `PUBLIC_APP_URL` changes, `beacon auth sync` should update the Atlas
registration.

## Protocol shape

Use an OAuth/OIDC-shaped broker rather than custom query-param trust.

Atlas endpoints:

```text
GET   /.well-known/openid-configuration
GET   /api/auth/beacon/jwks
GET   /auth/beacon/start
GET   /auth/beacon/callback/microsoft
POST  /api/auth/beacon/token
POST  /api/auth/beacon/register
POST  /api/auth/beacon/rotate-secret
GET   /api/auth/beacon/me          # directory management view (HTTP Basic)
PATCH /api/auth/beacon/me          # edit the beacon's listing  (HTTP Basic)
```

Beacon endpoints:

```text
GET  /auth/atlas/start
GET  /auth/atlas/callback
POST /auth/atlas/complete
```

The Atlas token response should include a signed identity assertion:

```json
{
  "iss": "https://beacon-mc.io",
  "aud": "beacon:<client_id>",
  "sub": "minecraft:<uuid>",
  "nonce": "...",
  "mc_uuid": "...",
  "mc_username": "...",
  "iat": 1770000000,
  "exp": 1770000300
}
```

Bedrock crossplay: a beacon running Geyser + Floodgate adds
`editions=java,bedrock` to `/auth/beacon/start`. When the Microsoft account
owns no Java profile, Atlas then asks XSTS (relying party
`http://xboxlive.com`) for the XUID and gamertag and asserts the player as
Floodgate will admit them: `mc_uuid` is the Floodgate UUID
(`00000000-0000-0000-<xuid as 16 hex>`), `mc_username` is `.Gamertag`, and the
assertion adds `"mc_edition": "bedrock"` and `"xuid"`. Beacon rejects a Bedrock
assertion whose UUID isn't derived from its XUID. Without the parameter, and
for every Java owner, the assertion is unchanged.

## Security requirements

- Redirect URIs must match exactly.
- `state` and `nonce` are required.
- PKCE is required even when the Beacon has a client secret.
- Authorization codes are short-lived, single-use, and stored hashed.
- Atlas never sends Microsoft, Xbox, or Minecraft tokens to Beacon.
- Beacon validates issuer, audience, nonce, expiry, and signature.
- Atlas publishes JWKS for identity assertion verification.
- Beacon client secrets are rotated through the CLI.
- The Atlas consent screen names the target Beacon and domain.
- Beacon sessions are first-party cookies scoped to the Beacon domain.
- Beacon production auth has no username/password fallback.

## Beacon auth implementation

Because Atlas owns Microsoft login, a beacon only needs a small first-party
session system and local Minecraft identities.

Beacon session behavior:

- HTTP-only cookie.
- Secure cookie when `PUBLIC_APP_URL` is HTTPS.
- `SameSite=Lax`.
- Server-side session row with expiry and revocation.
- Signed or encrypted session token using `BEACON_SESSION_SECRET`.

Beacon stores:

```text
auth_identities
- id
- atlas_subject
- mc_uuid unique
- mc_username
- verified_at
- last_seen_at

users
- id
- identity_id unique
- created_at
- updated_at

user_profiles
- user_id
- role: admin | player
- status: approved | pending | revoked
- mc_sync_status
- created_at
- updated_at
```

Beacon should not store Microsoft account IDs, Microsoft emails, Minecraft
access tokens, Xbox tokens, passwords, or editable Minecraft usernames.

## Directory management

There is no Atlas operator dashboard. A beacon manages its own listing from its
OWN dashboard (`/admin/atlas`) over Atlas's management API, authenticated with
the registration credential as HTTP Basic (`Authorization: Basic
base64(client_id:client_secret)`):

```text
GET   /api/auth/beacon/me   # the beacon's full management view
PATCH /api/auth/beacon/me   # edit listing: the `listed` toggle, profile, privacy
```

A beacon is private by default; the operator promotes it to a public listing
and edits its profile through these endpoints. `joinPolicy=gated` points Atlas
visitors at the beacon's normal invite/review flow; `joinPolicy=open` points
them at Beacon's public Minecraft-login flow. A beacon cannot self-suspend —
`status` is Atlas-internal moderation.

## Product surfaces

Beacon:

- `/sign-in`: one primary `Continue with Minecraft` action.
- `/join`: preserve the ticket UX; identity step is Minecraft-only.
- `/auth/atlas/start?flow=public-join`: public Atlas join entrypoint; Beacon
  verifies the listing is still active, listed, and open before approval.
- `/claim`: first verified Minecraft account becomes admin.
- `/players/[username]`: read-only verified Minecraft identity panel.
- Admin settings: no Microsoft credentials. Show Atlas auth broker status.

Atlas:

- Broker consent screen: `Continue to <Beacon name>`.
- Target domain is prominent.
- Players do not need Atlas accounts to sign into a Beacon.

CLI:

- No Microsoft client ID or secret prompts.
- Registers or syncs the beacon's auth client with Atlas.
- `beacon auth status`, `beacon auth rotate-secret`, `beacon auth sync`.
- Does not own `joinPolicy`; operators set public/gated access from the web
  dashboard under `/admin/atlas/profile`.

## Tradeoff

This makes `beacon-mc.io` infrastructure part of the login path for Beacons
using hosted Minecraft auth. That is the right tradeoff if the product goal is
for custom domains, Tailscale, and self-hosted installs to work without Azure
setup. The alternative is per-Beacon Microsoft OAuth, which preserves full
decentralization but creates too much setup friction for the target operator.
