# Beacon: architecture

This document describes one beacon: a self-hosted Minecraft server plus a web
app to run it. Each beacon is independent. Beacons can opt in to publishing to
a public directory (Beacon Atlas), but the per-beacon architecture below is
the same either way.

The dashboard is exposed via Tailscale Funnel at
`https://mc.<tailnet>.ts.net` (the default) or via Caddy on an
operator-supplied custom domain. `COMPOSE_PROFILES` picks the mode; see
`docs/CUSTOM_DOMAIN.md`. Default access is invite-only: admin-issued share
links plus the Minecraft allowlist. Atlas-listed beacons can also opt into
**Open** public access, where any verified Minecraft login is auto-approved
after Beacon re-checks that its Atlas profile is still active, listed, and
open. There is **no email channel** and no username/password production
fallback: Atlas brokers Microsoft/Minecraft login and Beacon stores only the
verified Minecraft identity plus local membership state.

The deployment is **two cooperating processes**:

1. **`web`** (public): Next.js app served by the ingress sidecar. Holds the
   auth session cookie, renders the UI, talks to SQLite. **No** Docker socket,
   **no** RCON write.
2. **`admin-rpc`** (private): small Node service on the compose network only.
   Holds the Docker socket and RCON write credentials. Exposes a narrow
   allowlist of operations to `web` over an authenticated internal HTTP RPC.
   Not reachable from the tailnet or the internet.

This split is the load-bearing security decision. If `web` is ever
compromised (auth bypass, vulnerable dep, session bug), the blast radius is
"sqlite contents plus the allowlisted RPC verbs," not "host root via the
Docker socket." Every privileged action (RCON write, container lifecycle,
backup, allowlist mutation) lives behind `admin-rpc`'s allowlist.

## Product goals

- **Host with confidence**: every admin operation needed to run the server
  from a browser: status, players, chat, console, lifecycle, backups, map,
  teleport, allowlist, bans, server settings, mod changes.
- **Make joining feel premium**: an admin-issued short invite code unlocks a
  pre-auth onboarding page with a curated 3D Vantage preview,
  rules, server identity, and verified Minecraft login. Public Atlas listings
  can skip the invite code and use the same verified login as an open-access
  entrypoint.
- **Make the world feel alive**: live map, player presence, chat, joins,
  deaths, advancements, quest/progression events, daily world summaries.
- **Make friends visible**: approved players can see public activity summaries
  for everyone: what friends built, discovered, achieved, lost, or changed.
- **Make modded play approachable**: admins manage recommended client mods
  and server mods in the app; players get a versioned Modrinth profile plus
  manual fallback instructions.
- **Beautiful by default**: shadcn/ui on Tailwind v4, dark-first, modern
  product typography, animated where it carries meaning, usable on desktop
  and mobile.
- **Public-but-locked by default**: Funnel-exposed, with invite-only as the
  baseline. Operators may explicitly choose Open public joining from their
  Atlas profile; Beacon still owns approval state and allowlist enforcement.
- **One-command lifecycle**: `beacon up` brings up the whole stack
  (`minecraft` + `admin-rpc` + `web` + ingress sidecar).

## Non-goals

- **Multi-server fleet in one beacon.** One Minecraft instance per beacon.
  Decentralization happens by running multiple beacons; Beacon Atlas is the
  optional directory that lets players find them.
- World editing UI and custom-recipe builders.
- Arbitrary jar upload as the primary mod install path. The app prefers
  curated Modrinth metadata and staged, restart-aware changes.
- Payments and donations.
- Per-beacon Microsoft OAuth setup. Atlas owns Microsoft/Xbox/Minecraft
  verification so each beacon can be a relying party instead of an OAuth app.

## Stack

| Layer            | Choice                                                  |
| ---------------- | ------------------------------------------------------- |
| Runtime          | Node.js 26                                              |
| Framework (web)  | Next.js 16 (App Router, Server Components, Turbopack)   |
| Framework (rpc)  | Hono                                                    |
| Language         | TypeScript 6                                            |
| UI               | Tailwind CSS v4 + hand-built shadcn-style primitives    |
| Auth             | Atlas-brokered Minecraft login + first-party sessions   |
| Persistence      | SQLite via Drizzle ORM (named volume `web-data`)        |
| Real-time        | Polling for most reads; SSE for operation streams        |
| RCON client      | `rcon-client` (in `admin-rpc` only)                     |
| Container ops    | Docker socket bound into `admin-rpc` only                |
| Map              | Vantage CLI as a managed `admin-rpc` subprocess; tiles served by `web` from a shared volume |
| Email            | None on a beacon                                        |
| Mods             | Modrinth API + generated `.mrpack` client profiles      |
| Network exposure | Tailscale Funnel **or** Caddy custom domain → `web:3000` |
| Workspace        | pnpm workspaces                                         |

Why Hono for `admin-rpc`: tiny, type-safe, no Next.js machinery needed for a
non-UI service. Why Atlas-brokered Minecraft login over local passwords or
magic links: beacons target local and small-VPS deploys, and running
transactional email infrastructure is friction we do not want. Recovery is
"ask the admin for a fresh invite code" or sign in again through Atlas.
Notifications return later as a native-app/push channel, not SMTP.

Why Vantage: its native generator reads world directories directly and its
React viewer embeds in the web app without an iframe or server-side plugin.
Any Minecraft loader, including vanilla, can host the map.

Why Modrinth first for mods: it gives typed metadata, versions, loader support,
side support, and dependency data. That lets the app validate compatibility
before staging server changes or generating a player client profile. Mod
sourcing is provider-agnostic behind the `ModProvider` seam
(`packages/shared/src/mod-provider.ts` — one registry entry + client per
source), so catalogs plug in without reshaping the verbs, UI, or persisted
data. Two providers ship today: Modrinth and CurseForge.

Provider APIs are reached through the **Atlas mod relay** by default
(`@thoughts-on-things/beacon-protocol/mod-relay` is the contract; Beacon Atlas serves it): a
registered beacon calls the relay with its
existing registration credentials, and the Atlas holds the one CurseForge key
(`ATLAS_CF_API_KEY`), caches responses across the whole fleet, and
rate-limits per beacon. No beacon operator signs up for anything. Transport
resolution lives in `apps/admin-rpc/src/lib/mod-providers.ts`: a local
`CF_API_KEY` overrides the relay for CurseForge, and Modrinth falls back to
direct API access when a beacon is unregistered or the Atlas is unreachable,
so browsing never breaks. The Minecraft container needs no provider
credentials at all — at recreate, admin-rpc resolves pinned CurseForge files
to direct `forgecdn.net` URLs and hands itzg plain `MODS`/`PLUGINS` URL lists
(`curseforge-container-env.ts`), while Modrinth installs keep riding itzg's
native `MODRINTH_PROJECTS`. A loadout's mod selection can mix sources; each
provider's entries serialize to its own env bucket on apply.

## Service topology

```mermaid
flowchart TB
    internet(["Public internet"])
    players(["Minecraft clients"])

    subgraph host["Host (VPS, home server or VM)"]
        direction TB
        ingress["Tailscale Funnel 443 → 3000<br/>or Caddy on your domain"]
        web["<b>web</b> · Next.js 16<br/>sessions, auth, SQLite<br/><i>no Docker socket</i>"]
        rpc["<b>admin-rpc</b> · Hono<br/>embedded + native Vantage"]
        mc["<b>minecraft</b><br/>itzg, any loader<br/><i>no plugin</i>"]
        docker[["host Docker<br/>/var/run/docker.sock"]]
        data[("./data, ./backups<br/>world files")]
        webdata[("web-data volume<br/>SQLite")]
        maps[("map-output volume<br/>tiles, settings, live/")]
    end

    internet -- "TCP 443" --> ingress --> web
    players -- "TCP 25565" --> mc
    web -- "HTTP + bearer RPC" --> rpc
    rpc -- "RCON 25575<br/>(not published)" --> mc
    rpc --> docker
    mc -- writes --> data
    rpc -. "reads ro" .-> data
    rpc -- "renders (rw)" --> maps
    web --> webdata
    web -. "reads ro" .-> maps
```

Public ingress: TCP 25565 (Minecraft) and TCP 443 (Funnel → `web`). Nothing
else. `admin-rpc` listens only on the compose network; `25575` (RCON) is
not published.

## Inter-process contracts

### `web` ↔ `admin-rpc`

- HTTP+JSON over the compose network (`http://admin-rpc:8080`).
- Shared bearer token in `ADMIN_RPC_TOKEN` (same env in both services,
  injected from `.env`).
- Every request includes a JSON body with the calling user's id, role,
  and a request id for the audit log. `admin-rpc` re-validates the role
  against its own copy of the user record (defense in depth: a `web`
  compromise can't lie about role).
- The verb set is a **strict allowlist** baked into `admin-rpc`'s router.
  Adding a new privileged operation is a deliberate code change in the
  RPC service, not a config tweak.
- `admin-rpc` writes to the audit log directly (not via `web`) so a
  compromised `web` cannot omit log lines.

The implemented verb set is the privileged surface; everything else
`web` does is unprivileged. Verbs return `{ ok, result, audit_id }` and
errors are typed.

| Group | Verbs | Notes |
| ----- | ----- | ----- |
| `allowlist` | `add`, `remove`, `list`, `syncSelf` | Drives approval flow. RCON wire spelling stays `whitelist` (Mojang). |
| `atlas.listing` | `get`, `set` | Per-beacon public-directory listing config. |
| `vantage` | `getConfig`, `applyConfig`, `status` | Persists renderer tuning, bounces the embedded Vantage CLI subprocess, and reports its runtime state to the /map banner. |
| `config.managed` | `get`, `set` | Which sections a `beacon.yaml` manages (see "Config as code" below). |
| `chat` | `bridgeSay` | Forwards an approved web message into Minecraft chat. |
| `clientMods` | `search`, `getProject` | Mod-provider proxy for client-mod browsing. |
| `clientProfile` | `get`, `newDraft`, `saveDraft`, `publish` | Builds the player `.mrpack` profile. |
| `lifecycle` | `restart`, `stop`, `start`, `recreate` | Docker control of the `minecraft` container. |
| `loader` | `switch` | Switch Paper / Fabric / Forge variants. |
| `mods` | `getCatalog`, `providers`, `search`, `getProject`, `apply`, `history` | Server-side mod staging + apply + rollback; provider availability. |
| `operations` | `list`, `get`, `cancel` | Long-running-operation control plane. |
| `snapshot` | `create`, `list`, `get`, `restore`, `rename`, `pin`, `delete`, `remotes.{list,save,delete,test}`, `schedule.{get,set}`, `announce.{get,set}` | Save-safe backups, restores, remotes, schedules. |
| `summary` | `regenerate` | Re-runs the daily-summary generator for a day. |
| `system` | `ping`, `managedEnv`, `performance`, `diskUsage` | Health, host introspection, perf metrics. |
| `worlds` | `list`, `create`, `activate`, `rename`, `delete`, `metadata.set` | Multi-world management on the bind mount. |

Adding a new privileged operation is a deliberate code change: extend
`@beacon/shared/rpc`, register an `admin-rpc` handler, and preserve
audit/role checks.

### Config as code (`beacon.yaml`)

A beacon's configuration can live in a `beacon.yaml` file
([docs](site/docs/manage/config-as-code.mdx)). The pieces:

- **`@beacon/shared/config`** is the engine: the document schema, and one
  section per config area (`loadouts`, `backups`, `map`, `chat`). Each
  section's schema is derived from the input schema of the write verb it
  applies through, so the file can't drift from what the dashboard accepts.
  `exportConfig`, `planConfig` and `applyConfig` take any `ConfigRpc`; the
  beacon is the state, so there is no state file. `schemas/beacon.v1.json` is
  generated from it (`pnpm schema:generate`) and a test keeps it current.
- **`web` serves `/api/v1/config`** (GET export, `plan`, `apply`) and
  `/api/v1/operations/<id>`, authenticated by admin API tokens (`api_token`
  table, SHA-256 hashes, `bcn_` prefix, scope `read` or `admin`; only `admin`
  applies). A token acts as the admin who created it; every call still goes
  through `admin-rpc`'s role check, input validation and audit log, and the
  audit row records `channel` and `api_token_id`. Apply takes the plan's
  `hash` and refuses (409 `PLAN_CHANGED`) if the beacon moved since; a
  part-way failure returns the sections already applied.
- **Locks live in `admin-rpc`.** `config.managed` records which sections the
  file owns. The router refuses a write verb that touches a managed section
  (`configSectionForCall`, from each section's guard list) unless the caller
  is on the `config` channel, which only the token API sets. The dashboard
  reads the same row to show "Managed in beacon.yaml" banners.
- **`beacon config`** in `packages/cli` is a thin client: it validates and
  resolves `${env:}`/`${file:}` references locally and calls the API.

When you add a write verb that changes a section's settings, add it to that
section's `guards` in `packages/shared/src/config/sections.ts`. For loadouts,
`apps/admin-rpc/src/verbs/config-guard-coverage.test.ts` fails when a verb
saves a loadout without a guard.

### `minecraft` ↔ `admin-rpc`

- **RCON** on `minecraft:25575`, password from existing `MC_RCON_PASSWORD`.
- **File access** to `./data/logs/latest.log` (through the `./data` bind) is
  available for the planned log-tail/chat ingestion slices.
- **File access** to `./data/whitelist.json` (Mojang's allowlist file, kept
  under its legacy name; through the `./data` bind). Approving a player calls
  RCON `whitelist add <name>` through `admin-rpc`, which updates the in-memory
  list and file; we never hand-edit the file.

### Server runtimes, capabilities and control

Beacon does not assume one kind of Minecraft server. Two facts in
`packages/shared/src/server-loader.ts` describe what the active server can do:

- **Runtime** (`SERVER_RUNTIMES`): what runs the server and how Beacon manages
  it. A runtime names its `ServerControlProtocol`, the capabilities every
  loader on it gets, and a `fixedMinecraftVersion` when it can't pick one.
  - `itzg`: the itzg/minecraft-server image every Java loader runs on,
    configured through env vars, managed over RCON.
  - `pumpkin` (experimental): the [Pumpkin](https://github.com/Pumpkin-MC/Pumpkin)
    server written in Rust, pinned by `PUMPKIN_RELEASE`. It is configured
    through `pumpkin.toml` and managed over the vanilla Management Protocol
    (MSMP). Each release serves exactly one Minecraft version.
- **Capabilities** (`LoaderCapability`): optional features, granted per runtime
  (`commandReplies`, `smartSleep`, `catalogMods`) or per loader
  (`tickMetrics`, `rosterUuids`, `bundledSpark`, `geyserCrossplay`). Callers
  gate on `loaderSupports(loader, capability)`, never on a loader id or `kind`;
  background cadences in admin-rpc use `liveLoaderSupports(capability)` so a
  loader switch turns them on or off without a restart.

Inside `admin-rpc`, everything that talks to the server goes through
`apps/admin-rpc/src/lib/server/`, reached via `gameServer()`:

- `control` (`ServerControl`) is the typed management surface: ping, online
  players, allowlist, operators, bans, messages, saves. Mutations return a
  `ChangeOutcome` (`changed` / `unchanged` / `rejected`) rather than reply
  text, and an unreachable server rejects with `ServerUnavailableError`.
- `console` (`GameConsole`) runs raw commands for what only a console can do
  (the operator console, `data get`, Paper's tick commands, spark, custom chat
  commands). `exclusive` holds it for a multi-command window.

`gameServer()` resolves the live runtime on every call, so a long-lived
reference follows a loader switch. Behind it, one connection per protocol:

| Protocol | `control` | `console` |
| --- | --- | --- |
| `rcon` | `vanilla-control.ts` (vanilla commands) | `rcon-console.ts` |
| `msmp` | `msmp-control.ts` over `msmp-client.ts` | `stdin-console.ts` |

MSMP listens on port 25585 inside the compose network only; its secret is
generated into `pumpkin.toml` and never leaves the data directory. Because
MSMP keys lists by UUID, `msmp-control.ts` resolves a name to its Mojang UUID
before adding it. The stdin console types the command into the server's stdin
through the server host (below); the server answers in `latest.log`, not to the
caller, which is what `commandReplies` gates (live map positions, player
vitals, the entity scan, the console's `/help` harvest).

**Switching runtimes.** A recreate that crosses runtimes can't carry the old
container's shape forward, so `runtime-container.ts` holds the difference:
image, entrypoint, user, healthcheck, and where `./data` mounts (`/data` for
itzg, `/pumpkin` for Pumpkin). Its itzg row mirrors the `minecraft` service in
`docker-compose.yml`; keep them in sync. On the Pumpkin side,
`pumpkin-config.ts` writes Beacon's settings and invariants (allowlist on,
online mode, no query or native Bedrock listener, the MSMP listener) into
`pumpkin.toml` in the stopped window, the way the itzg entrypoint writes
`server.properties`. The last itzg image is remembered in the container
profile so switching back restores it.

### `admin-rpc` ↔ `web` (map data)

- **Vantage output volume**: `admin-rpc` writes manifests and tiles under
  `/map-output/vantage/<world>`. `web` mounts the volume read-only and serves
  it through the session-gated `/map-app/<...>` route.
- **Federated Atlas stream**: when an operator explicitly enables public map
  publishing and Vantage live mode is healthy, the heartbeat advertises only a
  protocol-v1 capability. An Atlas visitor then fetches Vantage artifacts
  directly from the beacon's `/api/atlas/map/<...>` route. That route admits
  only the manifest, texture array, and manifest-addressable tile shape, then
  crosses the existing authenticated web → `admin-rpc` boundary to the private
  sidecar. Atlas is never in the map data path and stores no map bytes.
- **Origin boundary**: the public stream route emits CORS only for the configured
  Atlas origin, strips client authorization, preserves ETags, and stops serving
  immediately when either the listing or map opt-in is disabled.
- **Public means public**: CORS prevents other browser origins from embedding the
  stream; it is not authorization against non-browser clients. The Beacon-side
  **Vantage world stream** toggle is the data-release boundary. Atlas
  `privacy.coords` controls whether Atlas displays the stream, but operators
  must turn the Beacon toggle off to revoke the stable public endpoint.
- **No direct RCON.** `web` always goes through `admin-rpc`.

**Where the server runs.** How admin-rpc *talks* to the server (above) is
separate from where the server *runs*. Every lifecycle call (start, stop,
restart, health waits, logs, stats, stdin, and the recreate's park → create →
verify → commit or roll back) goes through one `ServerHost`, reached via
`serverHost()` in `apps/admin-rpc/src/lib/server-host/`. The operations
executor and the verbs never name the mechanism. `BEACON_SERVER_HOST` picks
the host (default `docker`):

| Host | The server is | Replacing it |
| --- | --- | --- |
| `docker` | the sibling `minecraft` container, over the Docker socket | rename the old container aside, create the new one from its shape (ports, mounts, networks, limits) plus the new env, remove the old one once healthy |
| `process` | a child process of admin-rpc in the all-in-one image (`docker/server`) | stop the child, persist the new env as changes over admin-rpc's own environment, start it again; roll back to the previous env on failure |

The process host can change the server's env but not its image: the
all-in-one image bakes in one itzg image, so `unsupportedBoot` refuses a Java
or runtime switch before the executor stops anything. It restarts a crashed
server like `restart: unless-stopped`, keeps an operator's stop across
restarts, mirrors the server's output to admin-rpc's stdout, and keeps
Beacon's own secrets out of the server's environment.

The all-in-one supervisor prepares the volume as root. Only admin-rpc can
execute the private Node binary with SETUID, SETGID and KILL capabilities to
launch and signal Minecraft as a separate user. The game and its health
probe run without those capabilities. Web has a third uid and shares the
SQLite directory and map output with admin-rpc. Admin-rpc binds to loopback.
All three share a network namespace, so keep RCON off public ingress.

The Docker host also remembers the container's shape (the container profile)
so a recreate can rebuild a container that was removed by hand. Stack-level
work (self-upgrade, the host fleet view) still talks to Docker directly: it
manages Beacon's own containers, not the Minecraft server.

### `admin-rpc` ↔ host

- **Docker socket** (`/var/run/docker.sock`, read-write): bind-mounted into
  `admin-rpc` only. The Docker server host uses it to drive the `minecraft`
  container; self-upgrade uses it for Beacon's own containers.
- **Backups dir** (`./backups`, read-write): bind-mounted into `admin-rpc`
  for the snapshot UI/RPC flow.

## Product planes

### Onboarding plane

The invite-code page is the first product surface. It should feel like joining a
living private world, not filling out an admin form.

- Default invite mode is a short code with manual admin approval.
- Admins can configure each code's expiration, max-use count (single-use,
  multi-use, event-scale), and approval mode (manual vs auto-approve).
- `/join` is public and accepts an invite code. Before a valid code, it shows
  only public-safe onboarding and Atlas profile fields. After a valid code, it
  shows server identity, rules, a curated Vantage preview, client setup steps,
  and a Minecraft login handoff.
- Full app, full map, live player details, chat, and server address stay behind
  approval. Open Atlas joining creates that approval automatically for verified
  Minecraft identities.

### Social plane

The app has one global social space, not a full Discord clone.

- Approved users can read and send global web chat.
- The global chat bridges to Minecraft chat with clear identity labels,
  rate-limits, moderation hooks, and audit records for web-originated sends.
- Admin announcements are rendered as first-class events in the same activity
  surface, but admin-only controls decide whether they broadcast to Minecraft.
- Chat, joins/leaves, deaths, advancements, quest events, and admin broadcasts
  feed the live activity timeline.

### Progression plane

Progression is derived from server facts before it becomes authored questing.

- Parse vanilla stats, advancements, player files, logs, and Vantage/player
  location data into durable activity events.
- Produce daily summaries for all approved users, then derive Monday-based
  weekly **World Chronicle** editions at read time: the party, playtime,
  milestones, deaths, advancements, public landmarks, and notable moments.
  Chronicle share cards stay member-gated and use a real low-resolution
  Vantage spawn tile when one is available (a branded globe fallback otherwise),
  so sharing never turns private activity into an anonymous public endpoint.
- Exact coordinates can be generalized for summaries when needed, but the
  default product stance is public within the approved server community.
- Manual/admin-authored quests layer on top of the event model later: goals,
  rewards, deadlines, participants, progress, and completion events.

### Mod plane

Mods are managed as staged product changes, not ad hoc shell edits.

- Client mods: admins choose recommended client-only mods per server/world.
  The app generates a versioned Modrinth `.mrpack` profile and fallback manual
  instructions.
- Server mods: admins search a curated Modrinth catalog, select compatible
  Paper/server-side mods, stage changes, see restart impact, create a backup,
  then apply through `admin-rpc`.
- Compatibility checks must include Minecraft version, loader/platform,
  dependency set, server/client side, and known restart requirement.

## Auth: Atlas-brokered Minecraft login, invites, and public open access

- Admins create rows in `invite_links` with a label, expiration, max-use
  count, and approval mode. Codes are stored as server-keyed HMAC hashes in
  the historical `token_hash` column; raw codes are only seen once (at create /
  rotate time).
- Invites are redeemed at `/join` by entering a short code. Beacon validates the
  code under rate limits, signs a short-lived join ticket carrying the invite
  id, and then sends the invitee through Minecraft login via Atlas. On callback,
  Beacon re-checks the invite row inside the transaction, creates a local
  `user` + `user_profile`, increments invite usage, and lands the user on
  `/pending` unless the invite is `auto_approve`.
- Open Atlas listings link to `/auth/atlas/start?flow=public-join`. After
  Minecraft login, Beacon re-fetches its own Atlas management view and only
  creates/promotes the local account as `approved` when the listing is still
  `active`, `listed`, and `joinPolicy=open`. Revoked users are not re-approved
  by public joining.
- Approval and auto-approval mark the profile `approved` and reset
  `mcSyncStatus` to `pending`; the allowlist reconciler converges Minecraft's
  whitelist to the set of approved profiles.
- `admin-rpc` exposes a bearer-protected `/server/status` endpoint that
  uses a Minecraft server-list ping for online state, version, MOTD,
  player counts, latency, and admin diagnostics; `web` re-exposes it to
  approved users at `/api/server/status` and renders a polling status
  banner.
- `admin-rpc` exposes a bearer-protected `/server/worlds/:name/archive`
  endpoint that streams one world as a `.tar.gz` (the active world from its
  newest full snapshot — or `?snapshot=<id>` — so the bytes are a consistent
  point-in-time; a dormant on-disk world straight off disk). It is a raw
  stream, not an RPC verb (the envelope is JSON-only) and not an operation
  (a long download must not hold the serial executor's lock). `web` gates it
  to admins at `/api/admin/worlds/[name]/download` and pipes the stream
  through — the world bytes live only on the privileged side, so this is the
  public door for them.

### Identities

- **User**: `{ id, name, created_at, updated_at }`
- **User profile**:
  `{ user_id, role, status, mc_username, mc_uuid, atlas_subject, verified_at, mc_sync_status, ... }`
  - `role`: `admin` | `player`
  - `status`: `pending` | `approved` | `revoked`
  - `mc_uuid` is the stable identity authority; usernames can change.
- **Invite code**: `{ id, token_hash, label, max_uses, use_count, expires_at, approval_mode, created_by_user_id, revoked_at, created_at }`
  - `approval_mode`: `manual` | `auto_approve`
- **Invite use**: `{ id, invite_link_id, user_id, used_at }`
- **Session**: first-party opaque token in an HTTP-only cookie, stored hashed
  in `app_session` with server-side expiry.
- **Bootstrap admin**: while no admin user exists, `admin-rpc` mints a
  one-time `/claim?token=...` URL at startup and logs it for the CLI/operator.
  Opening the latest URL verifies a Minecraft identity through Atlas and creates
  the approved admin account. A restart before claim rotates the URL.

### Invite & approval flow

1. Admin opens `/admin/invites` and creates an invite code with a label,
   expiration, max-use count, and approval mode.
   - `web` writes the row, HMAC-hashes the code, audit-logs `invite.create`.
   - New players go to `/join` and enter the code; `/join?code=...` is only a
     convenience prefill URL.
   - "Generate / rotate code" rotates the stored hash and returns a fresh code
     once; the previous code stops working.
   - Revoke sets `revoked_at`, audit-logs `invite.revoke`.
2. Invitee opens `/join`.
   - `web` validates the code (unexpired, unrevoked, under max uses) under
     per-client rate limits.
   - `/join` shows server identity, rules, a restricted preview slot,
     client setup overview, and a Minecraft login handoff.
   - On callback, Beacon verifies Atlas's identity assertion, creates the local
     account/profile, increments `use_count`, and writes `invite_uses`.
   - Manual invites create `status='pending'` and land on `/pending`.
   - `auto_approve` invites create `status='approved'`, reset allowlist sync
     state, and nudge the reconciler.
3. Admin sees the pending row in `/admin/people`.
   - Reviews the verified Minecraft username/UUID.
   - Clicks **Approve** → `web` sets `status='approved'`, resets sync state,
     and nudges `admin-rpc:allowlist.reconcile`.
   - Or **Revoke** → `status='revoked'`; the reconciler removes the player
     from the Minecraft allowlist.
4. Approved user lands in the app, sees the server address, can join
   Minecraft, can use global chat, and can access the full live
   map/social surfaces.

Profile status is a small state machine, and the allowlist reconciler follows
it:

```mermaid
stateDiagram-v2
    direction LR
    [*] --> pending: manual invite
    [*] --> approved: auto-approve invite, open listing or admin claim
    pending --> approved: admin approves
    pending --> revoked: admin revokes
    approved --> revoked: admin revokes
    revoked --> approved: admin approves again
    approved: approved (on the allowlist)
    revoked: revoked (removed from the allowlist)
```

Trust model: the invite code **is** the access credential, with admin controls
(single-use, expiry, manual-vs-auto-approve, revoke, rotate) as the levers.
Open Atlas access is a separate explicit operator choice on the listing
profile, and Beacon re-checks the current Atlas record before every public
approval.

### Authorization at the edges

- `web` middleware/server guards: app routes require `status='approved'`.
  Public auth/onboarding routes include `/sign-in`, `/join`, legacy `/signup`,
  `/pending`, and `/auth/atlas/*`. Admin routes additionally require
  `role='admin'`.
- `admin-rpc`: re-validates role on every call by SELECTing the user from
  the shared SQLite. Never trusts the role field in the request body.
- All `admin-rpc` calls are audit-logged with `(user_id, verb, args_hash,
  result)` regardless of pass/fail. Web-owned admin actions that mutate app
  tables, such as invite create/resend/revoke, write matching audit rows in
  `audit_log`.

### Session edges & abuse mitigation

- Destructive `admin-rpc` verbs (`snapshot.delete`, `worlds.delete`,
  `loadouts.delete`, `operations.cancel`, `lifecycle.recreate`) carry an
  in-process per-(user, verb) sliding-window rate limit at the RPC router,
  so a compromised `web` cannot flood the privileged surface.
- Planned abuse controls: per-IP rate limiting on `/join`,
  `/auth/atlas/*`, chat send, and unauthenticated routes (in-memory token
  bucket; bumps to a SQLite-backed limiter if we outgrow it).
- `next-safe-action` (or equivalent) for every mutating server action;
  CSRF protection relies on same-site HTTP-only cookies plus server-side
  session validation.
- All cookies `Secure; HttpOnly; SameSite=Lax`.
- Audit log table is admin-readable only; never deleted via the UI.

## Persistence

`./web-data/db.sqlite` (named volume), shared between `web` and `admin-rpc`
(read for both, write for both; they each manage distinct tables).

Schema is defined in `packages/shared/src/db/`. The canonical list lives
there; the table groups currently in play are:

- **Auth/session tables**: `user`, `app_session`, `user_profile`.
- **Access control**: `invite_links`, `invite_uses`.
- **Audit & control plane**: `audit_log`, `operations` (long-running ops),
  `scheduled_jobs`, `settings`.
- **Chat**: `chat_messages` (soft-deleted, multi-source) and
  `chat_ingest_cursor`.
- **Activity & summaries**: `activity_events`, `mc_player_presence`,
  `daily_summaries`.
- **Waypoints**: `waypoints` (player-authored map pins).
- **Mods**: `client_mod_profiles`, `server_mod_sets`.
- **Snapshots & remotes**: `snapshot_remotes`.

`admin-rpc` runs Drizzle's `better-sqlite3/migrator` once at boot before
opening its HTTP server; `web` waits for `admin-rpc`'s healthcheck before
serving traffic.

## Repo layout

```
beacon-mc/
├── ARCHITECTURE.md             ← this file (per-beacon architecture)
├── docker-compose.yml          ← minecraft + web + admin-rpc + ingress
├── tailscale-serve.json        ← Funnel config: 443 → web:3000
├── Caddyfile                   ← custom-domain ingress config
├── justfile                    ← local dev and diagnostics (just.systems)
├── README.md
├── pnpm-workspace.yaml
├── package.json                ← root, scripts only
├── data/                       ← minecraft world (gitignored)
├── backups/                    ← snapshots (gitignored)
├── web-data/                   ← sqlite + auth state (gitignored)
├── packages/
│   ├── shared/                 ← types + zod schemas shared by web + admin-rpc
│   ├── beacon-protocol/        ← beacon ↔ Atlas wire contract (heartbeat, publish, management)
│   ├── minecraft/              ← Minecraft login/identity/skin/ping helpers
│   ├── launch/                 ← launch engine core used by the launcher
│   ├── ui/                     ← shared UI primitives
│   ├── site/                   ← docs + changelog + installers, packaged for npm
│   └── cli/                    ← the `beacon` operator CLI
├── apps/
│   ├── web/                    ← per-beacon Next.js dashboard
│   ├── admin-rpc/              ← per-beacon private backend (Hono on Node)
│   └── launcher/               ← desktop launcher (Tauri)
└── site/docs/                  ← operator docs published at beacon-mc.io/docs
```

## Decisions worth flagging

- **Two processes is the security boundary.** Do not regress this by
  bind-mounting `docker.sock` into `web`, or by adding RCON write
  capability to `web` "just for one feature." When you need a new
  privileged op, add a verb to `admin-rpc`'s allowlist.
- **`admin-rpc` is reachable only on the compose network.** Do not
  publish its port to the host, do not Funnel it, do not Serve it.
- **Roles are re-checked at the boundary.** `web` enforces in
  middleware, `admin-rpc` re-enforces by re-reading the user. Don't
  trust `web`-supplied role claims.
- **Verified Minecraft login, no email channel.** Local/VPS-friendly: no SMTP,
  no Resend, no custom domain just for transactional mail. Recovery is
  "ask the admin to issue a new invite code" or repeat the Atlas login; we
  accept that tradeoff for a friends-and-family server. Notifications return
  later as native app/push, not email.
- **Invite-only is the default, not the only mode.** Admins can create
  configurable codes, but approval-required remains the default. Atlas profile
  **Open** mode is the explicit public alternative, and all access changes are
  represented as DB rows with auditability.
- **Allowlist is server-of-truth.** We never hand-edit `whitelist.json` (the
  legacy filename Mojang still uses); the reconciler uses RCON `whitelist`
  commands to make the running server match approved profiles.
- **Player summaries are public inside the approved community.** The social
  loop depends on seeing what friends did. Avoid exposing exact sensitive
  details anonymously; do not make private-by-default summaries.
- **The Vantage renderer is not publicly published.** The CLI runs
  inside `admin-rpc`, its output volume is mounted read-only into
  `web`, and `web` gates `/map-app/*` on an app session.
- **Pre-auth map is restricted.** Invite onboarding can show a preview,
  but not the full live world to anonymous traffic.
- **SSE, not WebSocket.** Funnel handles HTTP/2 cleanly; SSE works
  without proxy buffering issues. Commands are POSTs, not duplex.
- **No tRPC.** `web` ↔ `admin-rpc` is a small typed surface; a hand-
  rolled client over Hono with shared zod schemas is enough.
- **No rebuild needed for invites.** Invites are DB rows, not env vars.
- **Mods are staged changes.** Client mod profiles can publish without restart;
  server mod changes require compatibility checks, backup, controlled restart,
  and audit entries.
- **Funnel exposure is documented and accepted.** With the two-process
  split, the worst case of a `web` compromise is sqlite + the verb
  allowlist. Bad, but not host root. Audit log is in `admin-rpc`'s write
  path, so attacker-via-`web` cannot scrub their tracks.
- **Two ingress modes, one at a time.** `COMPOSE_PROFILES` selects either
  the `tailscale` sidecar (Funnel, default) or the `caddy` sidecar (TLS for
  a custom domain). `web` does not share the tailscale netns; it listens on
  the compose network and the active proxy reverse-proxies `web:3000`. `web`
  is still never published to the host, so this is the same exposure surface
  as `admin-rpc`, not a new trust boundary.

## Open questions / deferred

- **Atlas member proof for gated profile sections.** Public Atlas visitors
  cannot yet prove membership in a beacon, so `members` sections render locked
  until a member-identity bridge exists.
- **Vantage historical comparisons.** Chronicle cards now use the current
  low-resolution spawn tile, but true before/after coverage and build-change
  imagery needs timestamped render snapshots or a server-side comparison
  pipeline. Keep that storage opt-in and bounded before extending the card.
- **Activity event fidelity.** Vanilla logs/stats may not prove "what was
  built" precisely. We may need a small Paper plugin later if parsing files
  and logs cannot support good summaries.
- **Console history search at scale.** Log files rotate. Do we ingest into
  SQLite (or duckdb) for searchability, or just provide ripgrep over the
  file? Defer until console UI exists and we have feel for it.
- **Mobile UX.** shadcn renders fine on mobile; map sidebar needs thought.
  Defer to map work.
- **Resource quotas.** If `web` ever hogs CPU it could affect the MC server.
  Add `cpus:` / `mem_limit:` in compose if observed.
- **Multi-tenant in one beacon.** Explicitly out of scope, but shape the
  `user_profile` table so adding a `server_id` later isn't a rewrite.
  Decentralization is many independent beacons, not one beacon hosting many.
- **Backup offsite.** Currently local tarballs. Off-host targets configured
  through the web admin Backups page are a feature, not an architecture change.
