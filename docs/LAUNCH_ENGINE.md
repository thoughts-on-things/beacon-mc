# Launch engine

> **Status: the launcher does a real install + boot.** The pure core
> (`@beacon/launch`) — play-URI contract, planner, orchestrator over injected
> ports, in-memory test ports — is unit-tested. The beacon-side JSON manifest
> (`GET /i/<id>/manifest.json`) is live and the launcher resolves it. The
> **`VersionResolver`** resolves real vanilla (Mojang) + Fabric/Quilt
> client/libraries/natives/assets/loader artifacts + launch arguments; for
> Forge/NeoForge it derives the official Maven installer artifact, verifies its
> SHA-1, and merges the installer-generated launcher profile before spawn.
> `buildLaunchSpec` substitutes the real templates. The launcher's **native
> ports are implemented in Rust** (`src-tauri/src/{instance,java,launch}.rs`):
> `instance_fetch` downloads → sha1-verifies → places each artifact (extracting
> natives) entirely in Rust, `JavaProvider` either discovers a system JRE
> ("system" setting) or **auto-downloads a tested Adoptium Temurin JRE**
> ("bundled", the default — sha256-verified, cached under `runtimes/<major>`),
> `loader_install` runs the official Forge/NeoForge installer inside the
> per-loadout instance when needed, and `ProcessSpawner` spawns + tracks the JVM.
> The webview runs the engine over these (`apps/launcher/src/lib/ports.ts`) and
> drives a live-progress launch on the real deep-link path. **Microsoft sign-in
> is wired**: the launcher signs in with the public-client device-code flow,
> stores the refresh token in the OS keychain, and threads a real
> `PlayerIdentity` into the launch so the client joins an online-mode server
> (see [AUTH_FLOW.md](AUTH_FLOW.md)). **Remaining:** the CLI's Node ports. This
> document is the design of record.

A player clicks **Play** on a Beacon's web page and, moments later, a correctly
modded Minecraft client is running and connected — no manual modpack install, no
version juggling. The launch engine is the code that gets from a `beacon://play`
deep link to a launched JVM. It must run in two hosts: the desktop **launcher**
(`apps/launcher`, Tauri) and a future **`beacon play`** CLI command. So the
engine is a shared package whose core is pure and whose side effects are
injected.

## Goals

- One shared engine usable by both the launcher and the CLI — the platform
  differences (file I/O, process spawn, Java) live behind a small set of ports,
  not forked twice.
- A **pure, testable core**: parse the deep link, resolve the install, diff it
  against what's on disk, and produce a launch command — all without touching
  the filesystem, the network, or a JVM.
- Honest modelling of the *whole* install, not just the mods: a `.mrpack`
  declares `{minecraft, fabric-loader}` but ships neither; the engine owns
  resolving the vanilla client, libraries, assets, natives, and the loader.
- Decentralised: a loadout lives on its **own beacon's web app**, not on Atlas.
  The engine talks to the beacon directly.

## Non-goals

- Not a general multi-account Minecraft launcher. One signed-in identity (the
  [Atlas auth broker](AUTH_BROKER.md) flow), one click, one server.
- Not server-side. Server Java/loader selection already lives in
  `@beacon/shared` (`java-runtime.ts`, `server-loader.ts`); this is the *client*.
- The engine does not own Microsoft auth — it receives an identity from the
  launcher/CLI host and threads it into the launch command.

## The pipeline

```
beacon://play  ─▶  resolve  ─▶  plan  ─▶  execute  ─▶  java  ─▶  loader  ─▶  spawn
  PlayTarget       Resolved       Instance    download+      ensure     installer   JVM
  {origin,id}      Instance       Plan        verify+reconcile  JRE      if needed  process
```

1. **Parse** — `parsePlayUri` (`@thoughts-on-things/beacon-protocol/play`) → `PlayTarget { beaconOrigin, loadoutId }`.
2. **Resolve** — fetch the loadout manifest from the beacon, then resolve the
   full artifact set: the vanilla version JSON (Mojang) gives the client jar +
   libraries + assets index + natives + main class; Fabric/Quilt metadata adds
   loader libraries and overrides the main class; Forge/NeoForge add an official
   installer artifact to run later. The manifest's mods round it out. Result: a
   `ResolvedInstance`.
3. **Plan** — `planInstance(resolved, localFiles)` diffs the resolved artifact
   set against what's already in the instance directory and emits a list of
   actions (download / keep / remove) plus the total bytes and the required
   Java major. **Pure.**
4. **Execute** — run the plan: download each missing artifact, verify its hash,
   write it; remove orphans. Progress is reported per phase.
5. **Java** — ensure a JRE of the required major version is present.
6. **Loader install** — only for Forge/NeoForge, run the official installer in
   the per-loadout instance and merge its generated launcher profile.
7. **Spawn** — `buildLaunchSpec` assembles the JVM args / classpath / game args
   / game dir; the spawner launches it.

Steps 1, 3, and 7 are pure functions in the core. Steps 2, 4, 5, and 6 are
sequenced by the orchestrator (`runLaunch`) but performed through **ports**.

## Ports (the injected seams)

The core depends only on these interfaces; each host supplies an implementation.

| Port | Responsibility | Launcher impl | CLI impl |
| --- | --- | --- | --- |
| `Fetcher` | GET JSON/text metadata and best-effort content length (manifest, Mojang/Fabric/Quilt meta, Maven `.sha1`) | Tauri `plugin-http` ✅ | Node `fetch` |
| `VersionResolver` | mc + loader → artifact list / installer spec | shared (webview TS) ✅ | shared (Node) |
| `FileStore` | list / fetch (download→verify→extract) / remove under the instance dir | Rust `instance_*` ✅ | `node:fs` |
| `JavaProvider` | ensure a JRE of major *N* | Rust: system discovery or Adoptium download ✅ | Adoptium download (Node) |
| `LoaderInstaller` | run official Forge/NeoForge installer and return generated profile | Rust `loader_install` ✅ | `node:child_process` |
| `ProcessSpawner` | spawn the JVM from a `LaunchSpec` | Rust `launch_spawn` ✅ | `node:child_process` |
| `ProgressSink` | report `{ phase, completedBytes, totalBytes }` | drives the install UI | a progress bar |

`Fetcher` is metadata-only: artifact **bytes never cross the IPC boundary** into
the engine. `FileStore.fetch` is the materialize step — the native host downloads,
sha1-verifies, and places each artifact (extracting a `natives` jar) in one Rust
call, so a fresh install of thousands of asset objects isn't shuttled byte-for-
byte through the webview. The orchestrator runs downloads with bounded
concurrency over a shared keep-alive HTTP client.

In-memory versions of the ports ship in `@beacon/launch/testing` so the whole
pipeline is exercised in unit tests.

## The `beacon://play` resolver decision

A loadout lives on its **own beacon's web app** (`/i/<loadoutId>`), not on Atlas.
So the engine must reach that origin directly — and today the deep link carries
**only** the loadout id, not the origin. The contract is fixed in
`@thoughts-on-things/beacon-protocol/play`:

```
beacon://play/<loadoutId>?host=<url-encoded beacon origin>
```

- The Play button (apps/web) knows its own origin (`publicAppUrl()`), so it
  builds the URI with `buildPlayUri`. The launcher/CLI parse it with
  `parsePlayUri`.
- The **full origin** (scheme + host + port) is encoded, not a bare hostname —
  a dev beacon is `http://localhost:3000`, production is `https://play.example`.
- Atlas is **not** on the play path. It is the public directory only. (An
  optional trust check — "is this host a *listed* beacon?" via Atlas
  `/api/directory` — can be layered on top; see Trust.)

**Manifest contract.** The engine needs the pack contents as data. Today the
beacon only serves the `.mrpack` *zip* at `/i/<loadoutId>/download`. The target
is a sibling JSON endpoint:

```
GET <beaconOrigin>/i/<loadoutId>/manifest.json  →  ClientPack (as JSON)
```

`ClientPack` (`@beacon/shared/client-pack`) already carries everything the
engine needs: `mcVersion`, `loader`, `loaderVersion`, and `mods[]` with
`downloadUrl` + `sha1`/`sha512` + `fileSizeBytes`. Until that endpoint ships, the
fallback is to fetch the `.mrpack` zip and read `modrinth.index.json` from it
(the engine's `Fetcher` + a zip reader). The `Fetcher` port and `ResolvedInstance`
type are identical either way, so this is a transport detail, not a redesign.

## Trust model

A `beacon://` link hands the launcher a host that will serve **executable code**
(mods are JARs that run in the game's JVM). A hostile link could point at an
attacker-controlled origin. Defenses, in order:

1. **Download-host allowlist.** Every mod's `downloadUrl` must be on
   `MRPACK_ALLOWED_HOSTS` (`cdn.modrinth.com`, `github.com`, `raw.githubusercontent.com`,
   `gitlab.com`) — enforced by `isAllowedDownloadHost` (`@beacon/shared/client-pack`).
   A manifest whose mods come from anywhere else is rejected before any download.
2. **Hash verification.** Every downloaded artifact is verified against the
   manifest's `sha1`/`sha512` before it is kept. A swapped file fails the plan.
3. **Official installer derivation.** Forge/NeoForge installer URLs are derived
   from trusted loader coordinates, not accepted from the beacon manifest; their
   Maven `.sha1` must validate before Rust executes the jar.
4. **User gate.** Install never starts silently: the launcher's confirm screen
   shows the beacon, the loadout, and the download size before the user commits.
5. **Optional listed-beacon check.** The host may cross-check the origin against
   Atlas's public directory and warn when a play link points at a beacon that
   isn't listed. This is advisory, not a hard gate (private beacons are valid).

The beacon origin's TLS is trusted for the manifest fetch itself; the allowlist +
hashes are what protect the *contents*.

## Package layout (`@beacon/launch`)

Pure core, no `node:*` / Tauri imports:

- `types.ts` — `ResolvedInstance`, `ResolvedArtifact`, `InstancePlan`,
  `FileAction`, `LocalFile`, `LaunchSpec`, `JavaRequirement`, `LaunchProgress`,
  `LoaderInstallerSpec`.
- `ports.ts` — the port interfaces + the `LaunchPorts` bundle.
- `manifest.ts` — `resolveInstance(manifest)` mapping `ClientPack` → the base
  `ResolvedInstance` (mods → artifacts, Java major from the MC version).
- `plan.ts` — `planInstance(resolved, local)` — the pure diff.
- `launch-spec.ts` — `buildLaunchSpec(...)` — substitutes the version JSON
  argument templates.
- `orchestrator.ts` — `runLaunch(target, ports)` sequencing the pipeline.
- `testing.ts` — in-memory ports (`@beacon/launch/testing`).

The play-URI contract is **not** here — it's a bilateral wire contract in
`@thoughts-on-things/beacon-protocol/play`, so apps/web can build the link without depending on the
launch engine.

## Auto-join (quick play)

The beacon's manifest route attaches the server's public join address
(`serverAddress`, from `MC_PUBLIC_HOST`/`MC_PUBLIC_PORT`; omitted when no
public host is configured). `resolveInstance` parses it defensively
(`parseServerAddress`, `@beacon/shared/client-pack`) and `buildLaunchSpec`
appends the client's native join args — `--quickPlayMultiplayer` on 1.20+,
`--server`/`--port` on older releases — so Play boots the game **onto the
server**, not just to the title screen. The address is advisory: absent or
malformed, the launch proceeds exactly as before.

### Saved to the multiplayer list

Quick play boots onto the server but Minecraft never records a quick-played
server in the multiplayer list — so a player who disconnects **without quitting
the client** would land on an empty list, with no way to rejoin. Before boot
the launcher seeds `<instanceDir>/servers.dat` (an uncompressed NBT
`{ servers: [ { name, ip } ] }`) with the beacon's own server, so the list is
never empty. It's hermetic and one-shot: each instance is one beacon's
`--gameDir`, and the write is **seed-if-absent** — once the file exists the game
owns it (the player's renames, reorders, removals, and the icon/resource-pack
flag the game writes on connect all survive). Implemented natively
(`src-tauri/src/server_list.rs`); the frontend calls it only when the manifest
advertised an address, best-effort like the options sync below.

## Shared game options

Instances are hermetic, so the game writes `options.txt` (video / audio /
controls) per instance — and a player's settings would otherwise reset on
every new server. Before each launch, the newest `options.txt` across all
instances (plus a `game-options.txt` mirror at the data root, which survives
instance deletes) wins and is copied into the instance about to boot;
newest-wins needs no exit hook, and copies preserve the source mtime so a
mirror of stale options can never outrank a file the game wrote since.
Implemented natively (`src-tauri/src/game_options.rs`), which itself honors
the default-on "Minecraft options: Shared" launcher setting — the opt-out
gate lives next to the mechanism, not in the webview.

## Done

- **`VersionResolver`** (`version-resolver.ts`) — Mojang version manifest +
  version JSON + asset index + Fabric/Quilt loader profile → the full
  client/libraries/natives/assets/loader artifact set, classpath, main class,
  Java major, and OS-filtered jvm/game argument templates. Forge/NeoForge
  resolve to official installer artifacts plus a post-install profile merge.
  Pure (Fetcher injected), every parser unit-tested against real-shaped fixtures.
- **Native ports** — the launcher's Tauri (Rust) `FileStore` / `JavaProvider` /
  `LoaderInstaller` / `ProcessSpawner` are implemented.
- **`buildLaunchSpec`** substitutes the real `${...}` argument-template
  placeholders (classpath, natives, identity, version, assets) and caps the heap.

## Deferred (the concrete next steps)

1. **CLI Node ports** — `FileStore` / `JavaProvider` / `LoaderInstaller` /
   `ProcessSpawner` equivalents for a future `beacon play`.
2. **`beacon play`** CLI command + the web Play button calling `buildPlayUri`.
   The CLI reuses the shared Minecraft exchange (`@thoughts-on-things/beacon-minecraft/minecraft-auth`)
   but supplies its own Microsoft sign-in (the launcher's is in Rust).

Related: [client mods are a per-loadout derived facet](../packages/shared/src/client-pack.ts);
the directory/globe integration the launcher already ships is independent of this.
