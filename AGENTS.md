# Agent guide

Working notes for AI coding assistants on this repo. This file is the operating
manual: how to run, validate, and change the codebase. Don't duplicate the
deep-dive docs below — link them.

**Deep dives** (read the relevant one before changing that area):

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — security boundary + service topology
- [`README.md`](README.md) — boot / ops overview
- [`docs/RELEASING.md`](docs/RELEASING.md) — release pipeline
- [`docs/LAUNCHER_WINDOWS_STORE.md`](docs/LAUNCHER_WINDOWS_STORE.md) — shipping the launcher to the Microsoft Store + the signed `.exe`
- [`docs/DEPLOY.md`](docs/DEPLOY.md) — deploying to a production host
- [`docs/AUTH_BROKER.md`](docs/AUTH_BROKER.md) — how Minecraft login is brokered by Beacon Atlas
- [`docs/CUSTOM_DOMAIN.md`](docs/CUSTOM_DOMAIN.md) — pointing a custom domain at the game server

## TL;DR

- **Run it:** `just dev` — the beacon stack (web :3000 + admin-rpc +
  Minecraft), seeded and exercisable on first load. See [Dev environment](#dev-environment).
- **Sign in:** Beacon uses Microsoft/Minecraft login. In local dev, use the
  floating [debug menu](#the-debug-menu) to switch seeded personas.
- **Validate:** from repo root, `pnpm typecheck` then `pnpm lint` (git hooks
  run these on commit). See [Validation](#validation-commands-run-from-repo-root).
- **UI work:** always do a real browser pass — typecheck/lint don't catch
  visual regressions.
- **Never `rm`** `data/`, `backups/`, `web-data/`, or repo-root world state —
  that's production data.
- **Privilege boundary:** `web` never gets Docker/RCON; every privileged op
  goes through `admin-rpc`. See [Privilege boundary](#privilege-boundary-read-before-changing-rpc-code).
- **Frontend is "block & pixel":** tokens only, no hardcoded hex, no
  glassmorphism. See [Frontend design system](#frontend-design-system).

## Repo shape at a glance

- `apps/web`: Next.js 16 (App Router, RSC, Turbopack). Public, unprivileged.
- `apps/admin-rpc`: Private Hono service. Owns Docker socket, RCON write,
  allowlist mutation, backups, lifecycle. Reachable only from `web` on the
  Compose network.
- `apps/launcher`: Cross-platform desktop launcher (Tauri v2 shell + Vite/React
  frontend). Reuses `@thoughts-on-things/beacon-ui`; follows native OS idioms, not the web design
  system. `build` is Vite-only — the Rust shell builds via `tauri:build`.
- `packages/shared`: Drizzle schema, shared services and RPC contract.
  Both `web` and `admin-rpc` depend on it; it builds via `tsc` before
  either app type-checks.
- `packages/minecraft`: Minecraft account and protocol helpers that both
  sides of the Atlas login use: the broker wire contract (`beacon-auth`),
  the Microsoft → Minecraft exchange, identity lookup, skins, and Server
  List Ping. Beacon Atlas consumes this package too, so it must never
  depend on `@beacon/shared`.
- `packages/beacon-protocol`: Atlas ↔ beacon wire contract (heartbeat,
  publish manifest, management API). Shared by Beacon Atlas and the
  publisher in `admin-rpc`.
- `packages/launch`: the pure launch-engine core behind the launcher.
- `packages/ui`: Cross-app primitives consumed by `apps/web`,
  `apps/launcher` and Beacon Atlas.
- `site/docs`: operator docs (MDX), published at
  [beacon-mc.io/docs](https://beacon-mc.io/docs).
- `packages/site`: packs `site/docs`, `CHANGELOG.md` and the CLI installers
  into one versioned npm package for Beacon Atlas. Its copies are build
  output; edit the originals.
- Published to npm with every release as `@thoughts-on-things/beacon-*`:
  `beacon-protocol`, `minecraft`, `ui` and `site`. Beacon Atlas pins these
  versions, so treat their exports as public API. Everything else is a private
  `@beacon/*` workspace package. See
  [docs/RELEASING.md](docs/RELEASING.md#npm-packages).
- `packages/cli`: operator CLI. Users deploy beacons with `beacon`, not
  `docker compose` directly.
- `data/`, `backups/`, `web-data/`: world, snapshots, sqlite — production
  data. Never `rm`.
- `scripts/`, `justfile`, `docker-compose.yml`: local dev and internal
  diagnostics. `just` (https://just.systems) drives the dev loop; run
  `just` with no args to list recipes.

## Validation commands (run from repo root)

```sh
pnpm typecheck    # generates Next route types, then tsc across all workspaces
pnpm lint         # eslint
pnpm build        # builds @beacon/shared, then admin-rpc and web
```

`apps/web/next-env.d.ts` is Next-generated and ignored. Do not commit them: `next dev` points them at `.next/dev/types`
while `next typegen` / `next build` points them at `.next/types`.

Git hooks are managed by [lefthook](https://lefthook.dev) (config in
[`lefthook.yml`](lefthook.yml)) and installed automatically by the
`prepare` script on `pnpm install`. `pre-commit` runs `lint` + `typecheck`;
`pre-push` runs `test`. To skip in a pinch: `LEFTHOOK=0 git commit ...`.

A few tests carry `{ skip: process.platform === "win32" }` — they need a POSIX
executable stub or a case-sensitive path. **A green run on Windows is not a
green run**: those still execute on CI's Linux runners, so when you change
logic underneath one, read it and update its fixtures too. `grep -rn "skip:"`
over the test files you touched is the cheap version of that check.

For UI work, **also do a real browser pass**: typecheck/lint/build don't catch
visual regressions. Use the `Claude_Preview` MCP if available; navigate to
`/`, `/sign-in`, `/join`, `/pending`, `/admin/{people,invites,settings,audit}`,
`/map` at both mobile (375px) and tablet/desktop widths. Check
`preview_console_logs` for runtime errors. Do not claim a UI task is done
without this.

## Dev environment

### Running it

```sh
just dev              # minecraft + admin-rpc + web (:3000), seeded
just logs [service]   # tail dev-stack logs; scope to web / admin-rpc / minecraft
just down             # stop + destroy the dev stack and .beacon-dev/ state
just launcher-web     # launcher frontend in a browser on :1420 (no Rust)
```

`just dev` is the default loop. It builds the real prod-shaped Docker stack
from the current checkout, runs the same migrations and code paths production
runs, then seeds the SQLite that backs `web`. Everything is exercisable on
first load. There is no `MC_DEV` env, no auth-bypass cookie, no parallel
session shape: production users sign in with Minecraft (brokered by Beacon
Atlas), while seeded debug personas mint a first-party session directly, only
behind `BEACON_DEBUG_MENU=1`.

Minecraft login is brokered by Beacon Atlas (see
[`docs/AUTH_BROKER.md`](docs/AUTH_BROKER.md)): beacons hold no Microsoft
credentials. Atlas is not part of this repository, so in local dev you sign in
through the [debug menu](#the-debug-menu), and admins see the "list on the
Atlas" invite instead of the homepage Atlas hero.

`scripts/beacon-dev.sh` has one extension point: `BEACON_DEV_HOOKS` names a
bash file it sources to add compose files, extra services, env, seed steps
and readiness checks (see the comment at the top of the script). That is how
a local Atlas joins the stack where one is available.

| Surface   | URL                     |
| --------- | ----------------------- |
| Web app   | `http://localhost:3000` |
| Minecraft | `localhost:25565`       |

### Seeded accounts

Every seeded web persona is a real `user`/`user_profile` row so app reads
exercise production paths. Switch personas with the [debug menu](#the-debug-menu);
it mints a first-party session directly (no password) and exists only when
`BEACON_DEBUG_MENU=1`.
Source of truth:
[`apps/web/src/debug/personas.ts`](apps/web/src/debug/personas.ts).

| Username      | Role   | Status   | Models                                            |
| ------------- | ------ | -------- | ------------------------------------------------- |
| `devadmin`    | admin  | approved | full access; bootstrap admin (claim token cleared)|
| `devplayer`   | player | approved | standard signed-in player                         |
| `devpending`  | player | pending  | joined via invite, awaiting approval              |
| `devfresh`    | player | pending  | legacy row missing Minecraft login                |
| `devrevoked`  | player | revoked  | admin kicked them                                 |

**Invite codes** (web `/join` flow) — three seeded codes, one per shape.
Reach them at `/join?code=<code>` or via the debug menu's join buttons:

| Code      | Shape                  |
| --------- | ---------------------- |
| `A2C4D6E` | auto-approve           |
| `F3G5H7J` | manual review          |
| `K4L6M8N` | expired (error path)   |

### What the seed writes

`dev:seed`
([`seed-beacon-dev.ts`](apps/web/src/scripts/seed-beacon-dev.ts)) runs after
`wait_for_http` succeeds and **refuses to run unless `BEACON_DEBUG_MENU=1`** —
belt-and-suspenders against ever touching a production DB. It writes the five
personas above (promoting `devadmin` and clearing the bootstrap claim token),
the three invite fixtures, the `atlas_listing` settings row (`enabled` only
when `BEACON_DEV_ATLAS=1`, i.e. a local Atlas is running), and telemetry
fixtures (`mc_player_presence`, `mc_player_stats`, `daily_summaries`,
`activity_events`, `waypoints`, the `worlds` table) so /home, /today,
/leaderboards, /players/[name], and /map render against real data on a fresh
boot.

### The debug menu

A floating amber chip in the bottom-left lets you switch personas
without typing credentials and jump straight into the three seeded
invite flows. Lives entirely under
[`apps/web/src/debug/`](apps/web/src/debug) (web), gated by a single env
(`BEACON_DEBUG_MENU=1`). Its server actions mint a first-party session
directly, so the resulting session uses the same session/profile shape as
normal Atlas-brokered auth.
The env is set only by `docker-compose.beacon-dev.yml` and `.env.dev`; it is
never set in any production deploy.

### LLM agent preview

`.claude/launch.json` invokes the same `just` recipes a human would. The
**web** preview runs `BEACON_DEV_OPEN=0 just dev` then tails
`docker compose logs -f web admin-rpc` so the launcher stays foreground
for preview tooling. `preview_stop` kills only the log tail; the
containers stay up so the next `preview_start` is fast. The seed prints
the local debug credential so an agent can use the persona switcher without
crawling the codebase.

### The embedded Vantage renderer

[Vantage](https://github.com/thoughts-on-things/vantage-mc) — a native
renderer — is Beacon's only map engine, with two serving modes managed in
Admin → Server → Map (see `map-supervisor.ts`):

- **Live (default, Vantage 0.7.0+):** `admin-rpc` supervises a continuous
  `vantage server` sidecar **per dimension** (`vantage-server-process.ts`) —
  Vantage's protocol-v1 data plane, which streams one dimension per process
  (`--dimension`, 0.11.0+). Each scans the save on a cheap metadata interval,
  bakes geometry lazily per requested tile into its own
  `vantage-server-cache/<world>/<slug>` tree on the `vantage-data` volume,
  and streams a dynamic manifest whose per-tile revisions let the viewer
  replace only changed tiles. Each sidecar binds non-loopback inside the
  admin-rpc container behind its own per-boot ≥32-byte bearer minted by the
  supervisor (env-only, never argv/logs); web fetches the set over the
  authenticated `map.liveAccess` verb and proxies
  `/map-app/live/<world>/[<slug>/]…` → that dimension's
  `/v1/worlds/default/…`, validating the player session, stripping client
  `Authorization`, and passing `If-None-Match`/ETag through so idle manifest
  polls — and repeat tile fetches, which carry a revision ETag from Vantage
  0.10.0 — cost a bodyless 304. Beacon currently disables live LOD wherever the
  binary can be told to (`--lod off`, 0.13.0+) because Vantage (still as of
  0.17.0) advertises its `.vlr` tiles but rejects them from the authenticated
  server data plane;
  scheduled mode still bakes its whole-world low-resolution pyramid up front. Pre-0.7.0 binaries fall back to scheduled
  automatically.
  Only the overworld's sidecar may run background prebake (operator toggle);
  the nether and the end bake purely on demand (`--prebake off`), so a
  dimension nobody opens costs its metadata scan and nothing else. Only the
  overworld drives the `map.status` banner, too — a secondary sidecar that
  can't start drops out of `liveAccess`, so the viewer never offers a tab that
  fails to load. That
  guarantee runs the other way as well: web caches `liveAccess` for 30s but
  reads `world.json` live, so serving the index also refreshes that cache —
  otherwise a sidecar that came up mid-window would be advertised as a tab
  whose artifacts then 404 against the stale routing table.
  The sidecar set is chosen when the layout is built, but a world grows a
  dimension the first time someone walks through a portal, so live mode also
  runs a one-minute `dimensions` watch that re-applies the layout when the
  on-disk set changes. It compares against the layout's *effective* mode, not
  the operator's raw setting — on a binary without `--dimension` the layout is
  pinned to the overworld, and re-deriving from config would disagree with it
  forever, restarting the map every tick. Scheduled mode needs no equivalent:
  a whole-save pass picks a new dimension up by itself — but its roster does
  not, so scheduled mode runs a `roster-paths` watch on the same cadence that
  keeps the roster's destinations level with the dimensions the render tree
  has. The publisher keys its dedupe on those destinations as well as the
  roster, so a new dimension's `players.json` lands on the next tick instead of
  waiting for somebody to move.
  The live cache is invalidated the way it is partitioned: a root-level
  signature over the world and generator version (which clears everything, and
  reclaims a world no longer served), and a per-dimension one over the bake
  knobs inside each `<root>/<world>/<slug>`. That split is load-bearing — the
  portal trip above restarts the layout with the nether now in the served set,
  and any root-scoped key that moves with it (the dimension list, the nether's
  roof cut) would read as "everything changed" and cost everyone their warm
  overworld for a dimension they were not in.
  Three things make it fast without taking Minecraft down, and they are easy
  to break. `vantage-server-process.ts` adds one interactive bake slot only
  when background prebake is active — without the spare, a player's first
  look queues behind a background bake; adding it to on-demand-only sidecars
  just wastes another arena. Beacon always passes an explicit `--memory`
  budget, because Vantage's host-RAM-derived default cannot know Minecraft
  shares the machine. After an OOM/SIGKILL the same handle and persistent cache
  restart in low-memory mode (prebake off, one slot), while repeated crashes
  back off to five minutes instead of resource-looping — a memory exit never
  earns a fresh backoff ladder, however long the child ran, or the ladder
  would reset on every OOM. Live sidecars on Vantage 0.13.0+ also run with
  `--lod off`: 0.14–0.15 advertise low-resolution `.vlr` artifacts that their
  authenticated server allowlist (`safeArtifactPath` upstream) then rejects, so enabling that pyramid only
  wastes work and gives every viewer permanent 503s — the viewer's own map
  memory covers the zoomed-out view instead. `--lod` is its own capability
  (`lodToggle`, 0.13.0), three releases newer than `--prebake`; gating the two
  together would hand an unknown flag to every 0.10–0.12 sidecar, which is the
  exact crash-loop the capability table exists to prevent. Scheduled renders
  are unaffected. Finally, the viewer
  must only bypass the browser cache for requests that
  already carry `If-None-Match` (the manifest poll); forcing `no-store` on
  every live request re-downloads every tile on every reload.
- **Scheduled:** short-lived batch passes
  (`vantage render <world> --assets … --out /map-output/vantage/<world>`,
  see `vantage-{paths,assets,process,output}.ts`) on an mtime-gated timer,
  served as static files by the session-gated `/map-app/[...path]` route
  with ETag revalidation. One pass writes every dimension the save has plus
  the `world.json` index, and it is still the only mode that bakes the
  whole-world low-res pyramid up front.

Client assets (block models/textures/biome data) are auto-downloaded per MC
version from Mojang piston-meta — the version read from the world's
`level.dat`. The viewer is NOT an iframe: `apps/web` consumes the public
`@thoughts-on-things/vantage-mc` React package via `vantage-map-shell.tsx`.
The package owns the biome, lighting, quality, navigation, dimension,
player-roster and shareable-camera controls — and, for live worlds, the
dynamic-manifest and roster polling; Beacon supplies its Overworld theme
variables, arranges those controls, and owns auth/status lifecycle (the
shell must NOT remount the viewer per manifest change in live mode).

Two viewer details are load-bearing and easy to undo:

- **Don't force `light.ambient`.** Each dimension ships its own atmosphere in
  its manifest, and the viewer only applies it when the embedder passed no
  `light` of its own. The nether's real ambient light is near zero, so
  passing Beacon's default `ambient: 0` renders it as a black plate.
  `vantage-viewer-inner.tsx` therefore passes `light` only when an operator
  has actually raised the floor; the admin control calls 0 "Match the
  dimension" for the same reason.
- **The control rail is Beacon's, the panels are upstream's.** Vantage pins
  the roster, biome legend, lighting and quality panels to the same
  top-right corner independently, so they overlap unless something stacks
  them. `.beacon-map-rail` is that something, and it publishes its width as
  `--map-rail-width` (plus `--map-rail-gutter`, the insets and gap the plate
  must leave beside it) on `.beacon-map-surface`, because the other half of
  the top row — Beacon's own world plate — is absolutely positioned in a
  different React subtree and can only be kept clear of the rail by a shared
  measurement. The dimension switcher is re-pinned into the bottom stack
  above the navigation cluster at **every** width, not just on phones:
  upstream's top-centre default assumes an empty top edge, and the plate's
  width is content-driven — a long world name or a wordy status cell widens
  it with no way for a centred row to know. Verify any change to these pins
  by measuring boxes at 320/375/768/1024/1280/1920 with the plate forced to
  its `max-width`; the content-sized plate hides the failure.

Live players (Vantage 0.13.0+, operator toggle, on by default) come from
`map-players.ts`: admin-rpc holds RCON, so it is the one tier that can see
where people are standing, and it republishes that every 2s as the
`players.json` feed Vantage serves and the viewer draws. Five RCON commands
per publish whatever the player count — `execute as @a[…] run data get entity
@s <path>` fans one command out over everyone online. Beacon never lets
Vantage read player save files (`--players` stays off), so the map shows who
is online now, never where everyone who ever logged in was last standing.
That last property has to be defended on the failure path too: the document
is marked `source: "host"`, so a viewer draws whatever is in it as live
positions. When RCON stops answering, the supervisor publishes an **empty**
roster rather than skipping the write — a roster left standing is a stopped
server's last known coordinates for every player, served as if current. The
publisher (`createRosterPublisher`) dedupes, so that costs one write and not
one per tick.
Spectators are excluded at the selector; vanish plugins are invisible to
vanilla RCON, so a server running one should turn the feed off. The roster
also supersedes `--focus-file`: a live feed steers prebake at the same
people, so the focus cadence only runs when live players are off.

### Third-party Vantage clients

Vantage Desktop 0.14.0 speaks the map protocol directly, so a player can open
this world natively instead of in the browser. Beacon serves that at
`/map-stream/<slug>/` — **one endpoint per dimension**, because protocol v1 is
one dimension per connection (`WorldDescriptor.id` is the constant `default`).
A path prefix works because the client resolves `.well-known/vantage` and
`v1/…` against *the address it was given*, not the origin; that is deliberate
upstream, and it is what lets one hostname serve three dimensions with no extra
ports.

This is the only map surface reachable without a beacon session, so its gates
are worth keeping straight, and they all live in the one route:

- **Off by default** (`mapDesktopClients`). Closed answers 404, not 403 — a
  beacon that hasn't opted in shouldn't advertise that it could.
- **Bearer only, never cookie.** A cookie-authenticated map endpoint on a
  public origin is something another site can make a browser fetch; every real
  client here holds a token, so there is no reason to accept one.
- **`map_client_token`, not `launcher_session`.** Same shape, different grant:
  signing the launcher out must not blind a desktop map, and revoking a leaked
  map token must not un-link the launcher. Players mint and revoke their own at
  `/map/connect`; only the SHA-256 is stored, so it is shown exactly once.
- **Approved members only, including for terrain.** The web viewer lets a
  pending invitee see the map as a backdrop; handing a third-party app a
  durable credential is a different thing.
- The artifact allowlist and the hop to the sidecar are `live-map-proxy.ts`,
  shared with the browser proxy — one implementation of what may be asked for,
  and one of where the internal bearer is attached.

The browser proxy (`/map-app/…`) authenticates through `resolveRequester`, so a
launcher-session bearer works there exactly like a cookie. That is upstream's
recommended host integration: keep the host's session middleware and let a
native client present its existing session, rather than standing up a second
player identity.

Known Beacon integration limits: no waypoints on the map, and the public
Atlas map serves terrain only — no roster, ever. A live player map is a live
location feed for real people, so `vantage-proxy.ts` (the federated path)
has no `players.json` artifact and must not grow one.
The same line is drawn one tier in: `/map-app/[...path]` guards terrain with
the loose `requireSession` on purpose, because /pending renders the map as a
backdrop while an invitee waits — but `players.json` is checked against
`status === "approved"` on *both* of that route's branches (the live proxy and
the static render tree scheduled mode writes it into), because /map itself is
approved-only and an unaccepted invite is not a reason to hand over where
people are standing. Everything on that route is `private, no-cache`: it is
all behind a player session, which a shared cache cannot key on.
Atlas publishing is federated and explicit:
`publishMap` advertises protocol-v1 availability in the heartbeat, then the
Atlas viewer reads `/api/atlas/map/...` directly from that beacon. Atlas never
stores or proxies the Vantage manifest, texture array, tiles, or thumbnails.
The heartbeat's `vantage.dimensions` count is what decides which entry point
the Atlas opens: present means the beacon serves a `world.json` index (so the
public explorer gets the dimension switcher too), absent means a beacon from
before the index whose only entry point is `manifest.json`. Opening the wrong
one is a dead map, so this follows what was advertised rather than probing —
which is also why the field must never be dropped from the heartbeat.
The generator follows the release channel managed in Admin → Server → Map (the
legacy `VANTAGE_VERSION` environment value is its bootstrap default) and only
accepts stable public GitHub releases with a SHA-256-verified Linux artifact
for the host architecture. The binary and Minecraft asset caches persist in
the `vantage-data` volume; incomplete releases and network failures retain the
last working version. Pin a concrete version in the admin map panel to hold or
roll back, or set `VANTAGE_BIN` for a custom build. The image retains the
version in `scripts/vantage-{version,sha256}.txt` only as an offline first-boot
fallback.
Admin → Server → Map exposes every operator-facing render control: serving
mode, dimensions, live players, scan interval, background warm-up, memory
budget, radius, tile span, light quality, biome blending, cave cutoff/full
geometry, the nether's roof cut, compression, and thread count. Beacon owns
`--assets` and `--out` (and the sidecars'
`--host`/`--port`/`--token-env`/`--players-file`); they are private managed
paths rather than operator configuration.

Both modes optionally issue an async `save-all` on the configured cadence so
freshly explored terrain reaches the map promptly, and both run Vantage under
`nice`/`ionice`. Bake-affecting config changes and generator-version bumps
invalidate the relevant output tree via signature files (`vantage-output.ts`);
the live cache and batch output invalidate independently.

With live players off, the supervisor still warms the map around the people
playing: every 20s `map-focus.ts` asks RCON who is online, reads the
overworld players' positions, and publishes them (deduplicated by tile) to
the `--focus-file` the overworld's sidecar watches (Vantage 0.10.0+).
Vantage prebakes outward from those points instead of from spawn, so terrain
is already baked before anyone opens `/map`. It is a scheduling hint and
nothing more — RCON down, nobody online, or an older sidecar all degrade to
the previous spawn-outward behaviour, and a publish failure is logged once
rather than retried silently. The file never reaches the nether or the end:
its block coordinates mean something else at 1/8 scale, and those sidecars
have no background bake to steer.

The version gate (`resolveVantageCapabilities`) is not the usual
assume-current-on-unknown check, because a wrong guess is not graceful here:
an older sidecar rejects an unknown flag and exits, so the supervisor would
crash-loop it. It answers every question at once — `--memory` (0.5.0),
`--prebake` (0.10.0), `--focus-file` (0.10.0), `--dimension` (0.11.0),
`--lod` (0.13.0), `--players-file` (0.13.0) — from the version when it
parses. Flags that arrived in different releases get different capabilities
even when Beacon only ever uses them together: `--prebake` and `--lod` are
three releases apart, and pairing them would hand `--lod` to every 0.10–0.12
sidecar. `readVersion` only knows the sibling `.version` file the installer
writes, so any custom `VANTAGE_BIN` reads as `"unknown"`; those get probed
once via the binary's own `--help` (which exits 0 and prints to stderr)
instead of guessed. Add any future flag to the same capability set rather
than a second probe.

### State, teardown & overrides

State persists under `.beacon-dev/` across runs, so `just dev` is idempotent: a
cold first build is ~3-5 min, re-runs ~10-30s. That persistence is why the
map readiness probe asks admin-rpc's `/health` for `map.mode` before deciding
what to look for: a stack that once rendered in scheduled mode keeps its
`manifest.json` forever, so a probe that accepted whichever artifact exists
would open the app on stale batch output while the live sidecar is still
starting or crash-looping. The stack **must not** delete
repo-root `data/` or `backups/`. `just down` is the destructive half — it
stops/removes the fixed-name containers + known named volumes and wipes
`.beacon-dev/` without rebuilding.

`just logs [service]` wraps `docker compose logs` against `.beacon-dev/.env`. A
bare `docker compose logs ...` targets the repo-root Compose env instead and
fails without explicit `MC_IMAGE` / `MC_VERSION`.

Useful overrides: `BEACON_DEV_WEB_PORT`,
`BEACON_DEV_MC_VERSION` (defaults to Fabric `26.3`, which must match the dev
seed's active loadout — change both together; production has no default),
`BEACON_DEV_MC_MEMORY`, `BEACON_DEV_OPEN=0`.

## Vantage × Minecraft version compatibility

**Mojang switched to year-based versioning after 1.21.** The `1.x.y` line
ended; current releases are `26.x`: 26.1 (2026-03-24), 26.1.2 (2026-04-09),
26.2 (2026-06-16) and 26.3 "Wilderness Bound" (2026-09-15) — see the
[Java Edition version history](https://minecraft.wiki/w/Java_Edition_version_history).
A `26.2` in `MC_VERSION` is a real version, not a typo for `1.26.x` or
`1.21.x`. If your training data predates March 2026 this will look wrong:
trust the user and the wiki, not your prior. Every 26.x release requires
Java 25 (the `java25` image tag); `requiredJavaMajor` maps exactly the 26.x
band and nothing past it.

Vantage's renderer needs to understand each MC version's chunk NBT
format. When MC ships a new format Vantage hasn't caught up to yet,
the CLI logs `Failed to load world '<id>'` and the supervisor parks
the [`map.status`](packages/shared/src/rpc/verbs.ts) state in
`world-load-failed`. The /map UI's status banner explains the failure
mode and tells operators to pin to a supported MC version until the
next Vantage release.

**Pin a known-good `MC_VERSION` in `.env`**. The recommended release
(`RECOMMENDED_MINECRAFT_VERSION` in the CLI) is the newest one that both
Paper ships a *stable* build for — itzg installs only stable Paper builds
unless `PAPER_CHANNEL=experimental` is set, so a version that is still
experimental fails to boot — and that Vantage has shipped explicit support
for. That is currently `26.3`: Paper has shipped stable 26.3 builds since
late October 2026, and Vantage 0.15.2 decodes 26.3's block-state palettes
(0.15.1 cannot); Beacon pins 0.17.0, which (like 0.15.4+) also renders 26.3's compact
default-state palette entries with their real block states. 26.4 is still in
snapshots. Check the
[Vantage releases page](https://github.com/thoughts-on-things/vantage-mc/releases)
before bumping either MC or the pin in
[`scripts/vantage-version.txt`](scripts/vantage-version.txt).

## Minecraft version downgrades

Treat Minecraft/Paper world upgrades as one-way unless a compatible backup is
restored. Paper's 26.1 release changed world data/dimension storage and says
worlds upgraded to 26.1 cannot be downgraded. Beacon's
`lifecycle.recreate` blocks known `VERSION` downgrades before it touches the
container unless `allowUnsafeVersionDowngrade` is set. That bypass preserves
the recreate rollback path if the new container fails health/RCON, but rollback
restores only container/env state; it cannot undo world data mutations caused by
an older server trying to load a newer world.

Beacon code that reads world files must support both storage layouts:
1.21-era Paper/Bukkit keeps dimensions as sibling folders
(`world`, `world_nether`, `world_the_end`) and player files under
`world/{advancements,playerdata,stats}`. 26.1+ keeps dimensions under
`world/dimensions/minecraft/*` and player files under
`world/players/{advancements,data,stats}`. Use
[`worlds-fs.ts`](apps/admin-rpc/src/lib/worlds-fs.ts) helpers instead of
hardcoding those paths.

## Testing server-side paths (MC / RCON / Vantage)

Anything that touches the real Minecraft server, RCON, or Vantage — the
`admin-rpc` Vantage supervisor, the chat-bridge tellraw flow, code that reads
`<world>/...` — can only be tested against the full stack. Run **`just dev`**:
it brings up the real `minecraft` + `admin-rpc` containers from the current
checkout.

- **Iterate by re-running `just dev`.** It rebuilds only the images that
  changed (~10-30s) and leaves the rest up, so you don't pay the Paper boot on
  each cycle. No raw `docker compose` needed.
- **Inspect world data on the host** under `.beacon-dev/data/` (a bind mount).
- **Tail a service** with `just logs admin-rpc` — e.g.
  `just logs admin-rpc | grep -i vantage` to watch the renderer come up. First
  render of a fresh world takes a few minutes once MC's autosave runs.
- **Reset with `just down`** (wipes `.beacon-dev/` safely), then `just dev`.
  Never `rm -rf` the world by hand.

## Privilege boundary: read before changing RPC code

`web` must never gain Docker or RCON-write capability. Every privileged verb
goes through `admin-rpc` with allowlist + role check + audit log. If a feature
needs a new privileged operation, add the verb to `admin-rpc`, not the web app.
Audit logging is not optional. See `ARCHITECTURE.md` for the full rationale.

Inside `admin-rpc`, talk to the Minecraft server only through `gameServer()`
(`src/lib/server/`): `control` for typed management (allowlist, ops, bans,
players, messages, saves), `console` for raw commands. Never import a
transport (RCON, MSMP, stdin) directly, and gate optional features on
`loaderSupports(loader, capability)` rather than loader ids. Not every server
answers console commands: anything that reads a reply gates on
`commandReplies` (Pumpkin's console only writes to the log). See "Server runtimes, capabilities and
control" in `ARCHITECTURE.md`. Tests stub the server with
`fakeServer(run)` from `src/test-support/fake-server.ts`.

---

## PR titles, PR bodies and docs feed beacon-mc.io

What ships here becomes public writing on beacon-mc.io, so write it for the
people who run servers:

- **The PR title is the changelog line** (release-please, squash merge). Say
  what a server owner gets, in their words: `feat(mods): install custom server
  mods from GitHub releases`, not `feat(admin-rpc): add custom provider`.
- **The PR body is the source for the release post.** For every
  user-visible `feat` or `fix`, the "What and why" says what changes for
  operators or players, where it lives (dashboard path such as
  **Server → Bedrock**, or the CLI command), and any requirements or limits.
  When a release ships features, Atlas drafts its blog post from the
  changelog and these PR bodies, and only writes what they and the docs say.
- **A user-visible feature ships with its docs page** in `site/docs`, in the
  same PR. The pages are served at beacon-mc.io/docs and indexed by search
  engines: `title` names the feature as people search for it, and
  `description` (70–160 characters) is the search snippet. Add the page to the
  folder's `meta.json`, and link it from related pages.
- Never invent claims in docs or PR bodies: no numbers you didn't measure, no
  roadmap promises.

# Frontend design system

The design language is the warm **"Overworld" v2**: warm near-black surfaces,
a grass-green primary, and a whisper of block bevel — Minecraft DNA in the
color and the pixel nod, everything else a serious modern tool. Headings and
prominent numerals are Bricolage Grotesque (`font-display`); body and UI are
Figtree (`font-sans`); data is Space Mono (`font-mono`); Silkscreen
(`font-pixel`) is reserved for tiny uppercase labels. The web app is
dark-only; Beacon Atlas is the light "parchment" half of the same language
(see [Dark mode only](#dark-mode-only-web)). The system is built on
Tailwind v4 + hand-built shadcn-style primitives. There is no
`tailwind.config.ts`: Tailwind v4 is CSS-first and tokens live in `@theme`
inside [`packages/ui/src/theme.css`](packages/ui/src/theme.css).

## Tokens: what they are and how to use them

All design tokens live in the `@theme` block in `packages/ui/src/theme.css`
(each app imports it via `@import "@thoughts-on-things/beacon-ui/theme.css"`). Tailwind v4 exposes
them automatically as utility classes (`bg-background`, `text-muted-foreground`,
`rounded-lg`, `duration-(--duration-fast)`) and as CSS variables
(`var(--color-primary)`, `var(--ease-emphasized)`). The language is the warm
**"Overworld"** v2: token NAMES are stable, values are warm.

| Category    | Tokens                                                                 |
| ----------- | ---------------------------------------------------------------------- |
| Color       | `background` (#100F0C), `foreground`, `card` (panel #1B1813), `surface` (raised #23201A — dialogs/popovers/menus), `popover`, `muted` (sunken field #0B0A08), `subtle`, `primary` (grass #46C97A), `secondary`, `accent`, `destructive` (redstone), `warning` (gold), `success`, `info` (diamond), `border`, `border-strong` (warm tan hairlines), `input`, `ring`, plus `text-{primary,secondary,muted,faint,fainter}` |
| MC palette  | `mc-grass`, `mc-grass-dark`, `mc-dirt`, `mc-dirt-dark`, `mc-stone`, `mc-gold`, `mc-diamond`, `mc-redstone`, `mc-lapis`, `mc-emerald`, `mc-xp`: decoration only (badges, icons, brand-mark cube faces). Don't pull these into core surface/text colors. |
| Radius      | `pixel` (0), `block` (6px), `xs`, `sm` (7px), default (9px), `md` (11px), `lg` (14px), `xl`, `2xl`, `full`. **Default to `rounded-lg`** for cards/panels/overlays, `rounded` for buttons/inputs/selects, `rounded-block` for badges/chips/eyebrows. `rounded-full` only for true pills (status dots, switches, avatars-as-pills). |
| Type scale  | `2xs` (11px) → `5xl` (48px), each with paired line-height              |
| Font family | `font-sans` (Figtree, body & UI), `font-mono` (Space Mono, data/code/stats), `font-display` (Bricolage Grotesque — headings, titles, prominent numerals; **not** uppercase in the web app, pairs with its built-in tight tracking, and carries tabular numerals so live stats don't jitter), `font-pixel` (Silkscreen — the Minecraft nod, TINY uppercase labels only: eyebrows, section labels, live/status captions, table headers). **Do not** apply `font-display`/`font-pixel` to body, descriptions, table cells, inputs, or button/badge labels (those are Figtree). `font-pixel` breaks below ~9px; `font-display` below ~13px. *Atlas exception:* the Atlas HUD/editorial surfaces (explorer, profile bridge, docs, consent) use small **uppercase `font-display`** micro-labels as their deliberate house idiom — keep new Atlas HUD labels consistent with their siblings rather than importing the web app's pixel-eyebrow treatment. The base layer also applies `text-wrap: balance` to `h1`–`h3`. |
| Motion      | `duration-{instant,fast,base,slow,slower}`, `ease-{emphasized,standard,spring,pixel}`: `ease-pixel` is `steps(6, end)` for stepped/discrete motion (block pulses, shimmers). |
| Animations  | `animate-(--animate-block-bounce)`, `animate-(--animate-block-float)`, `animate-(--animate-block-pop)`, `animate-(--animate-pixel-shimmer)`, `animate-(--animate-pixel-pulse)`, `animate-(--animate-block-spin)` |
| Shadow      | `xs`, `sm`, `md`, `lg`, `glow`, plus block-feel: `bevel` (a soft warm top highlight — the "whisper of block bevel"), `bevel-strong`, `block-sm`, `block-md` (card elevation), `block-lg` (hover lift for interactive cards, pairs with `block-md` at rest), `block-press` (collapsed inset for `active:`), `block-glow` (grass-glow primary button), `field` (sunken inset for inputs/wells), `window` (the deep drop under floating marketing window mockups). Don't reach for Tailwind's default `shadow-xl`/`shadow-2xl` — they're not in the brand scale. |
| Gradients   | `gradient-primary` (grass, on the primary `Button`), `gradient-danger` (redstone, the hero "Stop server" affordance). |

**Rule:** never hardcode `#hex`, `0.85rem`, `160ms`, or `cubic-bezier(...)` in
component code. If a value isn't in the token set and you genuinely need a new
one, add it to `@theme` first. Inline arbitrary values like `text-[#fff]` are a
smell: flag them in review.

The brand palette is **load-bearing**: warm grass-green primary on warm
near-black surfaces. Don't switch to shadcn's neutral defaults, and don't
re-introduce the cool slate v1 values.

## Block & pixel patterns

These are the recurring compositions that give the app its Minecraft feel.
Reach for them instead of inventing alternatives.

- **Card / panel surface**: `rounded-lg border border-border bg-card shadow-(--shadow-block-md)` plus an absolutely positioned `::before` carrying `shadow-(--shadow-bevel)` so the warm top highlight survives bg changes. The `Card` primitive does this already.
- **Button**: the primary is `gradient-primary` + `shadow-(--shadow-block-glow)` + `active:translate-y-[1px]` — a grass gradient with a bright top highlight and grass glow, settling 1px on press. Labels are Figtree, sentence case (not uppercase). Don't replace the press with a `scale-95`; don't reach back for the v1 solid-fill + 2px block-press.
- **Input / select**: `shadow-(--shadow-field)` (a soft inset) makes the field read as a sunken warm well. Always pair with `border-border-strong bg-muted`; focus adds `border-ring` + a grass ring.
- **Brand mark decoration**: the pixel `BeaconMark` SVG (`packages/ui/src/beacon-mark.tsx`) is the standard "block" glyph — a crisp 1px-rect grass ziggurat, drawn from a fixed green ramp so it reads the same in either palette. Reuse it (optionally with the `block-bevel` top-highlight utility) for any "block" decoration rather than introducing a new asset.
- **Display font in headings**: use `font-display` (Bricolage) on `PageHeader` titles, `CardTitle`, `DialogTitle`, and prominent stat numerals — sentence case, no `uppercase`, no `tracking-wide` (the utility carries its own tight tracking). The tiny uppercase eyebrows, section labels, and live/status captions are `font-pixel` (Silkscreen); button and badge labels are Figtree.
- **Pixelated avatars**: any `<img>` from `mc-heads.net` gets `className="pixelated rounded-block ring-1 ring-border-strong"`. The `pixelated` utility forces nearest-neighbour scaling so the player head reads as chunky pixels at every size.
- **Stepped motion**: `animate-(--animate-pixel-pulse)` and `animate-(--animate-pixel-shimmer)` use stepped timing functions so the eye reads each frame discretely. Reach for these over CSS `animate-pulse` when the surface is supposed to feel digital/block-y (status dots, skeletons).
- **Eyebrow chip**: `rounded-block border border-primary/40 bg-primary/10 px-2.5 py-1 font-pixel text-2xs uppercase tracking-[0.14em] text-accent-foreground`: pulled out as the `PageHeader` `eyebrow` slot. (Every `--color-*` token has generated utilities — write `text-accent-foreground`, `border-mc-gold/45`, not the arbitrary `text-[color:var(--color-…)]` form.)
- **Stat strip**: dashboard KPIs sit in ONE bevelled container (`rounded-block border border-border-strong bg-border-strong shadow-(--shadow-block-md)` + the `::before` bevel) whose cells are a `grid gap-px` of `bg-card` tiles, so the dividers are hairlines, not stacked borders. Each cell: tinted icon slot (`size-9` bevelled square), pixel-caps label, `font-display` numeral. See `KpiStrip` on home and the `/admin` overview strip — copy one of those rather than laying out separate boxed cards.
- **Hairline spec grid**: the same `gap-px` trick backs every small key/value grid (`JoinInstructions` fields, the install-guide `SpecCell` row, World card pulse stats, daily-recap tiles). One bordered wrapper, `bg-border-strong`, cells `bg-card`.

## Primitive library

Shared primitives live in [`packages/ui/src`](packages/ui/src) and are
imported from `@thoughts-on-things/beacon-ui`; the handful of web-only pieces (`CardLink`,
`McIcon`, `PlayerAvatar`, `RankChip`) live in
[`apps/web/src/components/ui/`](apps/web/src/components/ui). Built by hand in
shadcn new-york style; Radix under the hood where interactivity needs it.
`cn()` (exported from `@thoughts-on-things/beacon-ui`) merges class lists.

| Primitive          | Notes                                                          |
| ------------------ | -------------------------------------------------------------- |
| `Button`           | Figtree sentence-case label, `rounded`, 1px settle on `active:`. `primary` is the grass gradient + glow; `secondary`/`outline`/`ghost` are warm-surface; `destructive` is solid redstone (use `gradient-danger` at the call site for the hero "Stop server"). `link` drops the chrome. Sizes: `sm`, `md`, `lg`, `icon`, `icon-sm`. Supports `asChild` via Radix Slot. |
| `Card` + parts     | `CardHeader`, `CardTitle` (renders in `font-display`), `CardDescription`, `CardContent`, `CardFooter`, `CardAction` (pins a corner action top-right across the title+description rows — pair with `CardLink`). Card surface composes `rounded-lg` + bevel + block shadow. |
| `Input`, `Textarea`, `NativeSelect` | Inventory-slot styling via inset top-dark/bottom-light. Use `Field` to wrap label + control + hint/error. |
| `Label`            | Radix label. Use `htmlFor` to bind.                            |
| `Badge`            | Tones: `neutral`, `primary`, `success`, `warning`, `danger`, `muted`, `outline`, plus MC-palette tones `gold`, `diamond`, `redstone`, `xp` (use sparingly: advancement chips, currency callouts). |
| `Separator`        | Horizontal/vertical dividers.                                  |
| `Dialog`, `Sheet`  | Modal + side panel. Sheet `side`: `top|bottom|left|right`.     |
| `Popover`          | Click-triggered floating panel. Used for the server status pill. |
| `Tabs`             | Animated underline / pill tabs.                                |
| `Tooltip`          | Hover affordance: must be wrapped in `TooltipProvider`.       |
| `DropdownMenu`     | Radix menu. Items support `tone="destructive"`.                |
| `Avatar`           | Used in the user menu.                                         |
| `Skeleton`         | Loading placeholders.                                          |
| `StatusDot`        | Tones: `online`, `offline`, `warning`, `neutral`, plus `pulse`.|
| `SegmentBar`       | Blocky Minecraft bar: a row of 7px full/half/empty pips that cross-fade on change. `value`/`max`/`segments` props; tones `health` (mc-redstone), `hunger` (mc-dirt), `xp` (mc-xp). Backs the live player vitals readout. |
| `CopyButton`       | Handles success/failure UI; `iconOnly` for tight spaces.       |
| `EmptyState`       | Use for empty tables/lists, not raw "no data" text.            |
| `PageHeader`       | Eyebrow + title + description + actions slot. Use on every top-level admin page. |
| `Field`            | Wraps label/hint/error around a control. Standard form pattern.|
| `Kbd`              | Keyboard chord display.                                        |
| `Table*`           | `TableScroll`, `Table`, `THead`, `TBody`, `TR`, `TH`, `TD`.    |
| `CardLink` (web)   | `components/ui/card-link.tsx` — the standard card-corner action: quiet pixel-caps link + arrow. Use inside `CardAction` for every "View all" / "Manage" corner. |
| `RankChip` (web)   | `components/ui/rank-chip.tsx` — gold/stone/dirt medal chip for ranks 1-3, plain numeral below. Shared by /leaderboards and the home hall-of-fame. |

If you need a new primitive, add it under `components/ui/` following the
existing patterns (`forwardRef`, `data-slot` attribute, `cn(...)`, cva for
variants). Do **not** install shadcn components via the CLI: it'll overwrite
our token-tuned primitives. Build by hand.

## Composition components (not primitives)

Higher-level pieces that compose primitives:

- `app-chrome.tsx`: `AppChrome` (authenticated shell), `AuthShell`
  (centered glass card for sign-in/pending/dead-ends), re-exports `PageHeader`.
- `hub-sidebar.tsx` / `console-sidebar.tsx`: the player hub and admin console
  navigation. Active item is **derived from `usePathname()`**: don't pass
  `active` from pages.
- `brand-mark.tsx`: Logo lockup. Badge ("admin"/"private") shown only at `lg+`.
- `user-menu.tsx`: Avatar dropdown with role badge, links, sign out.
- `server-status-pill.tsx`: Compact `● 2/20` chip + Popover with full status.
- `join-instructions.tsx`: Server connection details (address, version, etc).
- `play-cta.tsx`: the canonical Play affordance — a split button. Main
  segment fires the `beacon://play` deep link (with the launcher-detect
  heuristic); the chevron opens a menu with every other way in (`.mrpack`
  download, manual guide, launcher download). Don't add standalone Play
  buttons: reuse this so the alternative install paths stay one click away.
- `chat-bubble.tsx`: the floating global chat. The closed bubble is plain
  CSS; the room (and `motion/react`) is a separate chunk loaded on open or on
  hover/focus intent. Phones get `ChatHeaderButton` in the top bar instead of
  a floating bubble, so nothing covers page CTAs. Keep `chat-room` out of its
  static imports (the read cursor lives in `lib/chat-last-seen.ts`).
- `pending-canvas.tsx`: Glass card over Vantage iframe for /pending.
- `map-shell.tsx`: Iframe + sidebar (mobile uses a Sheet).

## Responsive approach

**Mobile-first** with Tailwind's standard breakpoints. Don't reach for custom
breakpoints: use the scale.

| Breakpoint | Width    | Use for                                              |
| ---------- | -------- | ---------------------------------------------------- |
| (default)  | < 640    | Phone. Single column. Hamburger menu. Chat opens from the top bar. |
| `sm:`      | ≥ 640    | Large phone / small tablet. Two-column where natural. |
| `md:`      | ≥ 768    | Tablet. Desktop nav appears.                         |
| `lg:`      | ≥ 1024   | Small laptop. Brand badge + user menu name appear.   |
| `xl:`      | ≥ 1280   | Wide desktop. Multi-column dashboard layouts.        |

The legacy `max-width:` queries from before the refactor are gone: don't
reintroduce them.

## Animation

Two layers, picked by purpose:

- **`tw-animate-css`** for state-driven enter/exit on Radix primitives
  (`data-[state=open]:animate-in fade-in-0 zoom-in-95`). Covers Dialog, Sheet,
  Popover, Tabs, Dropdown, Tooltip. **No runtime JS.**
- **`motion/react`** (the Framer Motion successor) for choreographed,
  list-driven motion: used in the chat room for message enter/exit and the
  `/join` onboarding flow (see below). Use sparingly; reach for
  `tw-animate-css` first, and the `animate-fade-in*` / `animate-slide-up` CSS
  family for one-shot card intros (it carries the `prefers-reduced-motion`
  guard; raw `motion/react` does not).

Token the motion: `duration-(--duration-fast|base|slow|slower)`,
`ease-(--ease-emphasized|standard|spring)`. Don't write inline cubic-beziers.

## Choreographed motion: the `/join` onboarding

The onboarding experience is the one place the app leans fully into
`motion/react`: a 3D "boarding pass" ticket reveals with a flip, follows the
cursor with a parallax tilt, steps through three acts, and on submit rips
along its perforation: the two halves tearing apart while paper-fragment
particles spray off and a synthesized rip plays. It lives in
`apps/web/src/app/join/`, split for composability:

- `join-experience.tsx`: orchestrator: wizard state, the 3D ticket shell,
  pointer-tilt parallax, and the cash-in (rip) sequence.
- `join-ticket.tsx`: ticket chrome: header, live panel, perforation + tear
  particles, tear-off stub, sheen, stepper.
- `join-acts.tsx`: the three act panes (welcome, Minecraft identity, account).
- `join-shared.ts`: types, the typed easing tuples, `errorLabel`.

Conventions for any motion-heavy surface like this:

- **Gate everything on `useReducedMotion()`.** Raw `motion/react` carries no
  `prefers-reduced-motion` guard, so every entrance/transition is written as
  `reduced ? false (or {duration:0}) : <target>`. Content must land at its
  resting state with motion off.
- **Easing comes from typed constants.** `@thoughts-on-things/beacon-ui` exports
  `EASE_EMPHASIZED` / `EASE_STANDARD` / `EASE_SPRING`
  (`packages/ui/src/motion.ts`) — `[number,number,number,number]` tuples
  mirroring the `--ease-*` tokens, typed so motion reads them as curves, not
  a widened `number[]`. `join-shared.ts` re-exports `EASE_EMPHASIZED` as
  `EASE_OUT`. Don't inline cubic-beziers.
- **Act transitions are keyed remounts, not `AnimatePresence`.** A single
  `motion.div key={act}` lets React swap the pane and play the new one's
  entrance: no exit choreography, no stuck-exit failure mode.
- **Sound is synthesized, not bundled.**
  [`lib/sfx.ts`](apps/web/src/lib/sfx.ts) builds every UI cue (step, match,
  tear, …) from Web Audio oscillators + noise bursts: no audio assets, no
  network. It honours a mute toggle persisted to `localStorage`; the
  AudioContext stays suspended until a user gesture, so cues only ever fire
  from a real click.
- **Submit can intercept for an animation.** `/join`'s account form uses
  `onSubmit` (not a bare `<form action>`) so the rip can play before the
  `redeemInvite` server action is invoked from a transition. Native
  constraint validation still gates the submit, so the animation only plays
  on a well-formed form.

## Icons

Two icon families, split **by surface**: pick one per surface, never
interleave them within a single component:

- **[`lucide-react`](https://lucide.dev)** is the default: UI chrome (nav,
  buttons, controls) and dashboard / telemetry surfaces (the home KPI strip,
  the Live feed, World Pulse). Standard size `size-4` (16px) inside
  text/buttons, `size-5` (20px) for emphasized contexts. Always wrap with
  `aria-hidden` if the adjacent text already conveys meaning.
- **`McIcon`** ([`components/ui/mc-icon.tsx`](apps/web/src/components/ui/mc-icon.tsx))
  on surfaces dedicated to game content: currently `/leaderboards` (each
  board is a Minecraft stat category); next, the `/today` achievement stream
  and player-profile achievements. Real Minecraft item/block textures
  vendored as static PNGs under `apps/web/public/mc-icons/`. Add new icons
  with the `mc-icons` skill (`.claude/skills/mc-icons/`), which fetches them
  from the McIcons catalog into that folder: never hand-draw game glyphs.

The test: a surface *about* game content takes `McIcon`; chrome and
dashboards take Lucide. Don't mix: full-colour Minecraft textures clash
beside flat Lucide line-art when interleaved row by row.

## RSC discipline: common landmine

Server components cannot pass non-serializable values (React component
references, class instances, functions with closures unless they're server
actions) to client components. **Symptom:** `"Only plain objects can be passed
to Client Components from Server Components"`.

We hit this once with `lucide-react` icons in nav item arrays. The fix pattern:
keep the data plain across the boundary and pick icons inside the client
component (see [`hub-sidebar.tsx`](apps/web/src/components/hub-sidebar.tsx),
which builds its nav items client-side).

Server actions (functions in `"use server"` files) **can** be passed to client
components and invoked there: see how `signOut` flows from `app-chrome.tsx`
into the `UserMenu` client component.

## Forms

- Use `<form action={serverAction}>` with the server actions in
  `apps/web/src/lib/actions/`. Don't reach for React Hook Form unless a form
  needs client-side dependent fields beyond what plain HTML can express.
- Wrap each control in `<Field label htmlFor hint?={...} error?={...}>`.
- For complex client state (like `useActionState` returning result UI), see
  [`invite-create-form.tsx`](apps/web/src/app/(admin)/admin/invites/invite-create-form.tsx).

## Tables

Use the `Table*` primitives. Wrap in `TableScroll` (handles overflow on small
screens) and set `min-w-[Nrem]` on the `<Table>` for readability. Show
`EmptyState` instead of an empty `<tbody>` row.

## Accessibility baseline

- Visible focus rings on every focusable element via the global
  `:focus-visible` rule in `globals.css`. Don't disable it.
- `aria-current="page"` on the active nav item (handled by `AppNav`).
- `aria-label` on icon-only buttons.
- `aria-live="polite"` on async status changes (status pill, copy button).
- Use semantic HTML: `<nav>`, `<main>`, `<section>`, `<header>`, `<dl>` for
  key-value lists, `<th scope="col">` etc.

## Dark mode only (web)

The web app has no light theme. Don't add `dark:` variants: tokens already
resolve to the dark palette. Beacon Atlas re-themes the same primitives light
("parchment") by overriding the **raw** palette vars (`--bg-*`, `--text-*`,
`--line-*`, shadows) while token names stay identical, so keep components
token-driven: a hardcoded color breaks that re-theme. Semantic `--color-*`
vars referenced via `var(...)` in inline styles resolve against `:root`, not
the nearest scope — inside a scoped palette, use the raw vars
(`var(--bg-panel)`) or generated utilities (`bg-card`), which do track scope.

---

# Code conventions

- Tailwind classes via `cn()` from `@/lib/cn`. Path alias `@/*` → `apps/web/src/*`.
- `forwardRef` on every primitive that wraps a DOM element.
- `data-slot="<name>"` on the root element of each primitive: used by
  shadcn-style targeting.
- `cva` for primitives with variants; pure `cn()` is fine for simple ones.
- Components in PascalCase, files in kebab-case (`server-status-pill.tsx`).
- Don't write trailing summary comments after a file. Don't reference the
  current task in a comment ("added for X").
- Don't add CHANGELOG entries: surface those in PR descriptions.

# Patterns to avoid

- Inline `style={{...}}` for color/spacing/animation. Use tokens. (The
  sanctioned exceptions are per-instance values a token can't express: a
  beacon's own accent color threaded through its cards/pins, and the
  live-globe / marketing-hero gradients.)
- New `.foo-bar` BEM-style class names in `globals.css`. Compose Tailwind
  utilities or extract a primitive instead. The exceptions in `globals.css`
  (`.app-bg`, `.map-frame`) exist because Tailwind utilities
  can't cleanly express their behavior; the bar is high.
- Off-scale radii. Use the documented per-component defaults (`rounded-lg`
  cards/panels/overlays, `rounded` buttons/inputs, `rounded-block`
  badges/chips/eyebrows) and keep `rounded-full` for true pills, dots, and
  avatars. Don't reach back for the v1 2px-everything look, and don't invent
  arbitrary `rounded-[Npx]` values — the scale runs `pixel` → `2xl`.
- `font-display` on body text, descriptions, table headers/cells, or inputs.
  Bricolage stops reading cleanly below ~13px; it stays an emphasis face,
  not a workhorse.
- Smooth `animate-pulse` / `animate-spin` on status indicators meant to look
  digital: reach for `animate-(--animate-pixel-pulse)` or stepped easing.
- Glass surfaces (`backdrop-blur-*` on cards). The aesthetic is flat block
  with hard bevels, not glassmorphism. Backdrop blur survives in exactly two
  places: the sticky header bar, and panels floating **over live map
  imagery** (the home map overlays, `/pending`'s canvas, the map HUD), where
  it buys legibility against a busy render.
- Custom breakpoints (`max-width: 760px`). Use the standard Tailwind scale.
- `hidden md:block` flips that re-render on every viewport change. Prefer
  `flex md:flex-row` style transforms when possible.
- Importing icons by passing the component reference across an RSC boundary.
  See "RSC discipline" above.
- Adding a Radix wrapper without checking what's already in `components/ui/`.
