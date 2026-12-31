# Changelog

## [0.89.0](https://github.com/thoughts-on-things/beacon-mc/compare/v0.88.2...v0.89.0) (2026-12-31)


### Features

* support Minecraft 26.4 and manage game rules from the dashboard ([#47](https://github.com/thoughts-on-things/beacon-mc/issues/47)) ([567e583](https://github.com/thoughts-on-things/beacon-mc/commit/567e583a3ba3a83f1aaa739dd810d805240a1484))


### Bug Fixes

* **dashboard:** make settings managed by beacon.yaml visibly read-only ([#45](https://github.com/thoughts-on-things/beacon-mc/issues/45)) ([f575936](https://github.com/thoughts-on-things/beacon-mc/commit/f575936a6216f74619e2bdc74e1578f49743661a))

## [0.88.2](https://github.com/thoughts-on-things/beacon-mc/compare/v0.88.1...v0.88.2) (2026-12-30)


### Bug Fixes

* **cli:** show the pinned Beacon version in the Hub and Console ([#42](https://github.com/thoughts-on-things/beacon-mc/issues/42)) ([68786e5](https://github.com/thoughts-on-things/beacon-mc/commit/68786e570671f62fd6eacf45fcccf188c04c46a7))
* **web:** restore the server status page at /admin/server ([#44](https://github.com/thoughts-on-things/beacon-mc/issues/44)) ([4456f86](https://github.com/thoughts-on-things/beacon-mc/commit/4456f86e313e9993535ce8e68f895f9c2fda24b8))

## [0.88.1](https://github.com/thoughts-on-things/beacon-mc/compare/v0.88.0...v0.88.1) (2026-12-29)


### Bug Fixes

* **config:** stop planning a restart for the default empty-server pause ([#40](https://github.com/thoughts-on-things/beacon-mc/issues/40)) ([e71168c](https://github.com/thoughts-on-things/beacon-mc/commit/e71168cd41b832a33f660d69857cbe542318707b))
* **launcher:** match the Tauri http plugin's Rust crate to its npm package ([#39](https://github.com/thoughts-on-things/beacon-mc/issues/39)) ([adbbda8](https://github.com/thoughts-on-things/beacon-mc/commit/adbbda8b4da049ce500d8d9bd180ded5a2ab1278))

## [0.88.0](https://github.com/thoughts-on-things/beacon-mc/compare/v0.87.1...v0.88.0) (2026-12-29)


### Features

* run a whole beacon in one container with the all-in-one image ([#29](https://github.com/thoughts-on-things/beacon-mc/issues/29)) ([1a51aab](https://github.com/thoughts-on-things/beacon-mc/commit/1a51aab306fe7f749ea3d586f1a7774875dc8f6c))


### Bug Fixes

* **server:** keep backups complete and the map working in the all-in-one image ([#38](https://github.com/thoughts-on-things/beacon-mc/issues/38)) ([75ac009](https://github.com/thoughts-on-things/beacon-mc/commit/75ac009a58e9c9585f35f4854c8ea4d447a77fb8))

## [0.87.1](https://github.com/thoughts-on-things/beacon-mc/compare/v0.87.0...v0.87.1) (2026-12-12)


### Bug Fixes

* **release:** let the launcher publish read the draft release ([#32](https://github.com/thoughts-on-things/beacon-mc/issues/32)) ([43d9d3b](https://github.com/thoughts-on-things/beacon-mc/commit/43d9d3b879f5873269afc2b76e0a09fe8aad1a91))

## [0.87.0](https://github.com/thoughts-on-things/beacon-mc/compare/v0.86.0...v0.87.0) (2026-12-12)


### Features

* **config:** manage a beacon from a beacon.yaml file ([#25](https://github.com/thoughts-on-things/beacon-mc/issues/25)) ([7dc5797](https://github.com/thoughts-on-things/beacon-mc/commit/7dc57977890748293aa70dc045149ca6fae2964e))


### Bug Fixes

* **release:** ship the launcher and CLI tarball again ([#31](https://github.com/thoughts-on-things/beacon-mc/issues/31)) ([651cfe8](https://github.com/thoughts-on-things/beacon-mc/commit/651cfe8e7d2d57a5d9338c18e9f093507d6f7d12))


### Refactoring

* **admin-rpc:** run the Minecraft server behind a ServerHost ([#28](https://github.com/thoughts-on-things/beacon-mc/issues/28)) ([980574d](https://github.com/thoughts-on-things/beacon-mc/commit/980574d0f0d5b86ee292f0f5dc3d2dd17c5404a3))

## [0.86.0](https://github.com/thoughts-on-things/beacon-mc/compare/v0.85.3...v0.86.0) (2026-12-11)


### Features

* run your server on Pumpkin, the Rust Minecraft server (experimental) ([#23](https://github.com/thoughts-on-things/beacon-mc/issues/23)) ([3b7daac](https://github.com/thoughts-on-things/beacon-mc/commit/3b7daac0065f87998355b6f3073ed031f36c7a7e))

## [0.85.3](https://github.com/thoughts-on-things/beacon-mc/compare/v0.85.2...v0.85.3) (2026-12-09)


### Bug Fixes

* **server:** grow the Minecraft heap on demand and return it when idle ([#24](https://github.com/thoughts-on-things/beacon-mc/issues/24)) ([eb2d1d8](https://github.com/thoughts-on-things/beacon-mc/commit/eb2d1d8dcb437f28264360dcbf41dfc7c8730dea))


### Refactoring

* manage servers through a protocol-neutral control layer, groundwork for Pumpkin ([#22](https://github.com/thoughts-on-things/beacon-mc/issues/22)) ([b201914](https://github.com/thoughts-on-things/beacon-mc/commit/b201914d9c565e7b863f91f25cb25783b3e88550))


### Documentation

* document crossplay and mods, and write PRs for the release notes ([#20](https://github.com/thoughts-on-things/beacon-mc/issues/20)) ([45ea5ea](https://github.com/thoughts-on-things/beacon-mc/commit/45ea5eab8e0c97880c05b3cc1860ee57fdd8f461))

## [0.85.2](https://github.com/thoughts-on-things/beacon-mc/compare/v0.85.1...v0.85.2) (2026-12-07)


### Refactoring

* **map:** lean on Vantage for the map and drop the pre-Vantage biome pipeline ([#12](https://github.com/thoughts-on-things/beacon-mc/issues/12)) ([68fd20f](https://github.com/thoughts-on-things/beacon-mc/commit/68fd20fd856e4b0cd6d107942cdaae073667940a))


### Documentation

* say clearly that Beacon is open source ([#13](https://github.com/thoughts-on-things/beacon-mc/issues/13)) ([14d9477](https://github.com/thoughts-on-things/beacon-mc/commit/14d9477e10e617115bd8b4fa7af25ef5fcdd893c))

## [0.85.1](https://github.com/thoughts-on-things/beacon-mc/compare/v0.85.0...v0.85.1) (2026-12-07)


### Documentation

* point download and company links at thoughtsonthings.io ([#9](https://github.com/thoughts-on-things/beacon-mc/issues/9)) ([a6922cc](https://github.com/thoughts-on-things/beacon-mc/commit/a6922cc40c4696685c9ca85678d1aac794d2ee46))
* show Beacon in action in the README ([#7](https://github.com/thoughts-on-things/beacon-mc/issues/7)) ([f29b62e](https://github.com/thoughts-on-things/beacon-mc/commit/f29b62edb1d57fb9f5307ef1475e3223b4a407a0))

## [0.85.0](https://github.com/thoughts-on-things/beacon-mc/compare/v0.84.0...v0.85.0) (2026-12-04)


### Documentation

* draw architecture, login and release diagrams with Mermaid ([#1](https://github.com/thoughts-on-things/beacon-mc/issues/1)) ([11af42a](https://github.com/thoughts-on-things/beacon-mc/commit/11af42aa90a36b0f2dfa6e3c879f056a4a2fcbe0))


### Build System

* publish the protocol, minecraft, ui and site packages to npm ([#2](https://github.com/thoughts-on-things/beacon-mc/issues/2)) ([a7b92ad](https://github.com/thoughts-on-things/beacon-mc/commit/a7b92add71c51720f3168b13c6577d483158f7d9))


### Chores

* release 0.85.0 ([#3](https://github.com/thoughts-on-things/beacon-mc/issues/3)) ([96759fa](https://github.com/thoughts-on-things/beacon-mc/commit/96759fa39162f85a035d186cad1673a16e560399))

## 0.84.0 (2026-11-29)


### Features

* Bedrock crossplay with Xbox sign-in (Geyser + Floodgate)
* default new beacons to Minecraft 26.3 with Vantage 0.15.2
* **mods:** install custom server mods from URLs and GitHub releases
* recognize Floodgate-prefixed Bedrock player names


### Refactoring

* prepare the beacon stack and Atlas for separate repositories

## 0.83.0 (2026-11-19)


### Features

* **atlas:** directory and profile a11y, UX and phone-bundle pass
* **atlas:** serve launcher downloads from downloads.thoughtsonthingsllc.com
* **web:** make home a hub that works without the map
* **web:** tighten data pages on mobile, stream presence, add loading and empty states


### Bug Fixes

* **build:** install better-sqlite3 from its bundled prebuilds
* **web:** AA text contrast, lazy chat panel, phone chat trigger


### Performance

* **atlas:** faster, cleaner landing page


### Build System

* upgrade pnpm to 12

## 0.82.0 (2026-09-29)


### Features

* **admin-rpc:** update the bundled Vantage map renderer to 0.15.1
* support Minecraft 26.x servers on Java 25 and default new beacons to 26.2


### Bug Fixes

* **admin-rpc:** publish world size and age to the Atlas from the mounted world
* **atlas:** fix the missing-key error on every docs page
* **atlas:** stop profile dates and globe counts breaking hydration outside en-US
* **launcher:** keep deep links opened during startup and stop double-handling them
* **launcher:** stop the updater starting two downloads and show real error messages
* **launcher:** time out stalled downloads and check Java download responses
* **launch:** pick Java 25 for year-based Minecraft versions instead of Java 8
* match NeoForge builds correctly for Minecraft 26.x releases
* **web:** hand approved players from /pending to /map without a full reload
* **web:** hide the chronicle map image when no render exists yet
* **web:** keep map pipeline labels readable on phones
* **web:** stop chat and map-connect timestamps breaking hydration outside the server's locale

## 0.81.1 (2026-09-16)


### Bug Fixes

* **atlas:** keep dark pages dark in portals; bound the map on phones

## 0.81.0 (2026-08-25)


### Features

* **map:** add one-click Vantage pairing


### Bug Fixes

* **atlas:** give the landing page back its scroll

## 0.80.0 (2026-08-22)


### Features

* **atlas:** rebuild the landing page


### Bug Fixes

* **map:** harden Vantage rendering and desktop setup

## 0.79.0 (2026-08-13)


### Features

* **launcher:** reconcile mods with Minecraft versions
* **map:** every dimension, live players, and Vantage Desktop


### Bug Fixes

* **map:** probe unknown Vantage builds before passing --focus-file

## 0.78.0 (2026-07-22)


### Features

* **map:** tune the live sidecar for latency and warm it around players


### Bug Fixes

* **atlas:** polish Vantage explorer controls

## 0.77.0 (2026-07-21)


### Features

* **atlas:** federate Vantage map streaming

## 0.76.1 (2026-07-19)


### Bug Fixes

* **web:** bump Vantage viewer to 0.8.0 to match manifest format 6

## 0.76.0 (2026-07-18)


### Features

* **web:** show deployed Beacon version

## 0.75.0 (2026-07-18)


### Features

* stream the world map live with the Vantage server sidecar

## 0.74.0 (2026-07-16)


### Features

* add cross-version smart sleep

## 0.73.0 (2026-07-15)


### Features

* redesign the Beacon Atlas and update Vantage to 0.5.0

## 0.72.0 (2026-07-14)


### Features

* **map:** manage Vantage versions in admin
* **map:** rework Vantage map experience

## 0.71.0 (2026-07-13)


### ⚠ BREAKING CHANGES

* **map:** alternate map renderer configuration and Atlas map publishing endpoints are removed.

### Features

* **map:** make Vantage the only renderer
* **maps:** support dynamic Vantage versions

## 0.70.1 (2026-07-13)


### Bug Fixes

* **map:** revalidate map tiles instead of caching them for an hour

## 0.70.0 (2026-07-13)


### Features

* **map:** update Vantage to 0.2.0 and make it the default renderer
* **map:** update Vantage to 0.3.0


### Bug Fixes

* **map:** real Vantage progress + crash diagnostics in the renderer status

## 0.69.0 (2026-07-11)


### Features

* **map:** update vantage deployment
* **web:** add weekly World Chronicle

## 0.68.1 (2026-07-11)


### Bug Fixes

* **cli:** copy Vantage package into image builds

## 0.68.0 (2026-07-10)


### Features


## 0.67.0 (2026-07-08)


### Features

* **mods:** multi-provider sourcing with CurseForge alongside Modrinth


### Documentation

* **atlas:** refresh docs for current product + trim ToS/privacy

## 0.66.0 (2026-07-03)


### Features

* **launcher:** Overworld redesign, client add-on mods, and a full server detail view


### Bug Fixes

* **ui:** tighten the Overworld token layer and sweep hardcoded values

## 0.65.0 (2026-06-30)


### Features

* **atlas:** pack map tiles into a log-structured store to cap R2 writes

## 0.64.0 (2026-06-30)


### Features

* **atlas:** lead beacon profiles with the world map as the hero


### Bug Fixes

* **atlas:** adapt the directory server-row colour to its surface

## 0.63.1 (2026-06-30)


### Bug Fixes

* **atlas:** design v2 follow-ups + drop partner offerings

## 0.63.0 (2026-06-30)


### Features

* design v2 (Overworld) — warm operator console, player Hub, light Atlas
* **voice:** add configurable voice chat settings


### Bug Fixes

* **mods:** drop the unreliable "belongs on the server" client-pack advisory

## 0.62.1 (2026-06-28)


### Bug Fixes

* **mods:** make mod-side determination advisory + overridable
* **security:** keep online status accurate under stealth mode
* **snapshots:** count nested restic packs in backups disk usage

## 0.62.0 (2026-06-27)


### Features

* **security:** secure-by-default hardening + a Security console
* **snapshots:** high-frequency cadences, decoupled offsite copy + retention, own page

## 0.61.0 (2026-06-27)


### Features

* **worlds:** download a world as a .tar.gz


### Bug Fixes


## 0.60.1 (2026-06-27)


### Bug Fixes

* **worlds:** strip forbidden in-world symlinks so imported worlds boot on MC 26.x

## 0.60.0 (2026-06-27)


### Features

* serve images + launcher from Beacon's own infra by default


### Bug Fixes

* **backup:** make version-safety read the world's real level.dat version
* **launcher:** put native library jars on the classpath for LWJGL 3.4 (MC 26.x)

## 0.59.4 (2026-06-26)


### Bug Fixes

* strip Beacon-owned env keys when restoring an old snapshot

## 0.59.3 (2026-06-26)


### Bug Fixes

* **ci:** deploy Atlas before the registry preflight to break the release deadlock

## 0.59.2 (2026-06-26)


### Bug Fixes

* check registry root on fly

## 0.59.1 (2026-06-26)


### Bug Fixes

* preflight registry mirror publishing

## 0.59.0 (2026-06-26)


### Features

* **dist:** serve launcher and images off Beacon-owned infra
* refine list beacon launch flow


### Bug Fixes

* clarify performance storage metrics
* handle open launcher browse servers
* **security:** harden invite-code rate limiter and debug-menu gate
* **snapshots:** repair restic repository access


### Performance

* **map:** cut Atlas interactive-map R2 storage & operation cost

## 0.58.0 (2026-06-25)


### Features

* one-click cloud deploys for beacons (DigitalOcean, Vultr, Linode, Hetzner)
* **voice:** voice health check, voice_host port-mismatch fix, player setup guidance
* **web:** redesign downloads & install-guide with the Atlas visual language


### Bug Fixes

* **snapshots:** stop restore-from-remote from bricking the local restic repo

## 0.57.0 (2026-06-25)


### Features

* **launcher:** ship to the Microsoft Store (MSIX) + default Windows to the Store

## 0.56.0 (2026-06-19)


### Features

* **mods:** surface upgrades, reconcile shared dependencies, and make the Mods page a central hub
* **snapshots:** skip regenerable mod caches (Distant Horizons LOD) + fix restic→R2 TLS

## 0.55.0 (2026-06-18)


### Features

* **commands:** in-game chat command system (!wp, !help, custom operator commands)
* interactive biome overlay for the map
* **snapshots:** rework backups — restic engine, scoped + DR restore, hub UI


### Bug Fixes

* **atlas:** make the interactive-map sync incremental so a busy world publishes
* **lifecycle:** self-heal the loadout when an upgrade reverts the container
* **metrics:** default broadcast-rcon-to-ops off so RCON housekeeping stays out of op chat

## 0.54.0 (2026-06-18)


### Features

* **cli:** add `beacon move` to relocate a beacon to another path/disk
* **lifecycle:** stream live Minecraft boot logs into the operation view


### Bug Fixes

* **atlas:** publish the interactive map from an actively-rendering world
* **console:** recover async-plugin command output from the server log
* **metrics:** stop beacon_perf RCON spam after a Minecraft restart

## 0.53.0 (2026-06-16)


### Features

* **atlas:** interactive 3D world map on beacon profiles
* **atlas:** shorten Atlas directory visibility window to 1 day
* **mod-config:** editor UI for per-mod configuration on loadouts
* **web:** reimagine the live/social surfaces as a story of moments


### Bug Fixes

* **loadouts:** let "Import live changes" capture the live server again
* **loadouts:** stop a just-applied change reading back as drift
* **metrics:** stop entity counter spamming ops with [Rcon] chat


### Performance


## 0.52.0 (2026-06-16)


### Features

* **console:** autocomplete, syntax highlighting & a richer operator console


### Bug Fixes

* **performance:** recover spark's async upload URL from the console feed


### Performance

* visibility-gated polling, barrel tree-shaking, SQLite tuning, leaner live-map writes
* visibility-gated polling, leaner live-map writes, DB + bundle tuning

## 0.51.0 (2026-06-15)


### Features

* live RCON console and operator (op) sync for web operators
* **mod-config:** foundation for per-mod configuration


### Bug Fixes

* **performance:** make spark loader-aware and pin it (fixes Paper)
* **performance:** make spark loader-aware and pin it, fixing Paper

## 0.50.0 (2026-06-15)


### Features

* **loader:** guard cross-format loader switches on existing worlds
* **loadouts:** recommend optional client mods on Paper/Vanilla servers
* **performance:** spark CPU profiler, cores-aware metrics, tick-stall visibility, opt-in CPU cap
* **server-config:** make loadouts the single source of truth

## 0.49.0 (2026-06-14)


### Features

* **launcher:** advanced settings, optional-mod toggles, and live pack sync
* **voice:** managed Simple Voice Chat — reworked for the current architecture

## 0.48.0 (2026-06-14)


### Features

* **loadouts:** verify mods at save time with auto-selected dependencies


### Bug Fixes

* **launcher:** save the beacon to the in-game multiplayer list on play

## 0.47.0 (2026-06-13)


### Features

* **launcher:** first-class Beacon session for launcher play (replace handoff token)
* **web:** UI/UX revamp — split Play CTA, unified stat strips, avatar-forward feed


### Bug Fixes

* **loadout:** self-heal a recreate that boots onto the wrong JRE

## 0.46.1 (2026-06-13)


### Bug Fixes

* **launcher:** handle repeated play handoffs
* **launcher:** play handoffs

## 0.46.0 (2026-06-12)


### Features

* **launcher:** design pass — real scrolling, glassier flow screens, adaptive layout


### Bug Fixes

* **launcher:** stop Forge/NeoForge instant crash; stream live game logs into a session view

## 0.45.0 (2026-06-12)


### Features

* **launcher:** add native glass materials
* **launcher:** auto-join the server on play + share Minecraft options across instances
* **map:** fix Atlas map previews and rethink the map UI

## 0.44.0 (2026-06-12)


### Features

* **launcher:** add Forge and NeoForge support


### Bug Fixes

* **loadouts:** validate loader version compatibility

## 0.43.0 (2026-06-12)


### Features

* **loadout:** source-of-truth revamp: derive, don't inherit


### Bug Fixes

* **web:** offer one-click Play before a beacon's first loadout exists

## 0.42.1 (2026-06-10)


### Bug Fixes

* harden auth, secrets, and launcher webview from codebase audit
* **upgrade:** make web self-upgrade host-safe — global lock, resource gates, deadlines, kept evidence

## 0.42.0 (2026-06-10)


### Features

* always offer one-click Play via a vanilla launch path


### Bug Fixes

* launcher stuck on start + applied loadouts reverting on compose up

## 0.41.1 (2026-06-10)


### Bug Fixes

* harden web self-upgrade flow
* support members-only launcher handoffs

## 0.41.0 (2026-06-10)


### Features

* add configurable chat announcer
* **web:** add admin role management


### Bug Fixes

* handle play deep links on launcher startup
* harden rpc and mod proxy inputs
* use production atlas for launcher directory
* validate loadout mod dependencies


### Refactoring

* move snapshot announcements to snapshots
* split map settings from config

## 0.40.0 (2026-06-10)


### Features

* **launcher:** Linux support, native window fixes, globe perf + platform-aware downloads
* **mods:** unified mod picker — shared UI, rich markdown, tabbed details

## 0.39.0 (2026-06-09)


### Features

* **downloads:** first-party download pages + launcher real-data/security fixes


### Bug Fixes

* **updates:** unmask web upgrade button; upgrade whole fleet from CLI

## 0.38.0 (2026-06-09)


### Features

* clarify memory budget telemetry
* **launcher:** per-server management + Tauri auto-updates


### Bug Fixes

* add atlas favicon

## 0.37.0 (2026-06-09)


### Features

* **launcher:** mod list, player face, launch stepper, Windows + footer polish

## 0.36.0 (2026-06-09)


### Features

* **launcher:** Windows support + public GHCR download


### Bug Fixes

* reconcile minecraft memory caps on recreate
* size memory caps from heap overrides

## 0.35.0 (2026-06-07)


### Features

* **launcher:** one-click Play → install → Microsoft sign-in → join
* **web:** compact homepage atlas module


### Bug Fixes

* improve modrinth version picker
* **web:** compact pending mobile alert

## 0.34.0 (2026-06-07)


### Features

* add short invite codes
* **web:** overhaul the server performance console


### Bug Fixes

* allow loadouts to downgrade for fresh worlds
* harden snapshot manifests
* keep atlas settings saves fresh
* limit atlas auth request bodies
* reject unknown world renames
* reject unsafe shared ingress tokens
* stream-limit atlas ingest bodies
* **upgrade:** stabilize self-upgrade flow
* validate managed world names

## 0.33.0 (2026-06-05)


### Features

* clarify public Atlas join setup
* **launcher:** scaffold Beacon Launcher (Tauri + Vite) with the designed UI

## 0.32.0 (2026-06-05)


### Features

* add public Atlas join mode
* **cli:** cross-platform support — local mode, Windows installer, Tailscale userspace


### Refactoring

* remove unused code paths

## 0.31.1 (2026-06-05)


### Bug Fixes

* **atlas:** repair public pages and docs after the identity rewrite

## 0.31.0 (2026-06-05)


### Features

* **atlas:** unify beacon identity — one credential for login, heartbeat & listing

## 0.30.0 (2026-06-04)


### Features

* **cli:** improve deployment runtime setup ux
* **og:** globe-native social cards across Atlas and invites


### Bug Fixes

* harden pre-launch security controls


### Documentation

* **atlas:** finalize legal pages

## 0.29.0 (2026-06-04)


### Features

* **atlas:** serve Microsoft publisher-domain verification file

## 0.28.0 (2026-06-04)


### Features

* **auth:** Minecraft login via Atlas broker — first-party heads, onboarding UX, legal pages
* **client-mods:** per-loadout derived client packs + journey prominence
* Minecraft login via Atlas broker — first-party heads, onboarding UX, legal pages


### Bug Fixes

* **atlas:** stop showing fabricated data on the beacon profile
* **memory:** cap per-container RAM so multiple beacons can't OOM the host

## 0.27.0 (2026-05-31)


### Features

* **allowlist:** self-healing whitelist reconciler so operators never sync by hand


### Bug Fixes

* **admin-rpc:** survive RCON socket reset during lifecycle ops
* **cli:** make multi-beacon custom-domain hosting work end-to-end
* **cli:** wire shared ingress into onboarding TUI deploy path

## 0.26.0 (2026-05-30)


### Features

* **cli:** shared Caddy ingress for multi-beacon custom-domain hosts

## 0.25.2 (2026-05-30)


### Bug Fixes

* self-upgrade reconnect, host CLI update, loadout whitelist, deploy port collisions

## 0.25.1 (2026-05-30)


### Bug Fixes

* **web:** stop phantom pending changes for enforced env keys


### Documentation

* revamp operator documentation for public alpha

## 0.25.0 (2026-05-30)


### Features

* token-free public install via the Atlas + public images (with branded installer)

## 0.24.0 (2026-05-30)


### Features

* **cli:** enforce a concrete BEACON_VERSION with an interactive upgrade picker
* **cli:** enforce concrete BEACON_VERSION + interactive upgrade picker


### Bug Fixes

* **cli:** refresh compose templates on upgrade/restart so stale installs heal

## 0.23.0 (2026-05-30)


### Features

* **atlas:** move 2nd region from lax to ams (Amsterdam)

## 0.22.0 (2026-05-30)


### Features

* **atlas:** auto-detect per-region globe node identity (multi-region)
* **self-upgrade:** web UI for Beacon release alerts + one-click upgrade
* **self-upgrade:** web UI for release alerts + one-click upgrade

## 0.21.0 (2026-05-30)


### Features

* **atlas:** migrate database from better-sqlite3 to Turso (libSQL)
* support multiple beacon instances

## 0.20.0 (2026-05-29)


### Features

* **admin-rpc:** derive + override the server JRE image on recreate
* **client-mods:** link client profiles to loadouts + fix MC version resolution


### Refactoring

* **config:** one source of truth per setting; whitelist as an invariant

## 0.19.0 (2026-05-29)


### Features

* federation globe home hero + local Atlas dev stack
* **web:** generated settings catalog + category-sidebar UX

## 0.18.0 (2026-05-28)


### Features

* **web:** graceful maintenance state in the server status pill


### Bug Fixes


## 0.17.1 (2026-05-28)


### Bug Fixes

* **atlas:** move EDIT_SECTIONS out of "use server" actions module

## 0.17.0 (2026-05-28)


### Features

* **atlas:** real data + design polish for /b/[slug] profile


### Refactoring

* replace MC_DEV runtime fork with seeded beacon-dev + debug menu

## 0.16.0 (2026-05-27)


### Features

* **atlas:** own operator-typed identity, slim heartbeat wire


### Bug Fixes

* **admin-rpc:** bypass version downgrade check when loadout targets a staged world

## 0.15.1 (2026-05-27)


### Bug Fixes


## 0.15.0 (2026-05-27)


### Features

* build atlas docs and changelog


### Bug Fixes

* **cli:** mitigate Let's Encrypt rate-limit lockouts on custom domains

## 0.14.0 (2026-05-26)


### Features

* add beacon dev teardown command


### Bug Fixes

* add beacon dev logs helper
* isolate beacon dev env
* repair beacon dev runtime readiness
* require explicit minecraft versioning


### Documentation

* clarify beacon dev lifecycle

## 0.13.2 (2026-05-26)


### Bug Fixes


## 0.13.1 (2026-05-26)


### Bug Fixes

* repair beacon startup and deploy diagnostics

## 0.13.0 (2026-05-26)


### Features

* **atlas:** boarding-pass auth ticket + robust connection arc
* **atlas:** cinematic beacon profile + directory→profile transition
* mod version picker + server loadouts


### Bug Fixes

* **cli:** nuke falls back to docker rm for root-owned container files

## 0.12.1 (2026-05-26)


### Bug Fixes

* **atlas:** sync identity from manifest, follow SRV on ping, surface save feedback, move Fly to ord

## 0.12.0 (2026-05-26)


### Features

* **cli:** add `beacon nuke` to wipe all containers, volumes, and data

## 0.11.0 (2026-05-26)


### Features

* **atlas:** guided-tour camera on landing globe


### Bug Fixes

* **cli:** drop alt-screen for onboarding so the form scrolls

## 0.10.0 (2026-05-26)


### Features

* **atlas:** orbiting Atlas-node satellites on the globe


### Bug Fixes

* **atlas:** seed previews and configure node registration
* **dev:** repair Claude Preview launch config for worktrees
* tighten beacon workspace commit guidance

## 0.9.0 (2026-05-26)


### Features

* **web:** NetworkHero on home dashboard

## 0.8.0 (2026-05-26)


### Features

* **web:** rich OG previews for invite links

## 0.7.0 (2026-05-25)


### Features

* add per-PR Atlas preview deployments on Fly.io
* **atlas:** subject-first globe with offline pins and region chips
* **cli:** in-TUI log viewer, alt-screen dashboard, visual polish


### Bug Fixes

* **atlas:** harden onboarding URL parsing + alpha-test footguns

## 0.6.0 (2026-05-25)


### Features

* deploy Atlas to Fly.io


### Bug Fixes

* restore first-admin claim handoff

## 0.5.0 (2026-05-25)


### Features

* admin worlds tab + home world card with custom fields
* **cli:** rewrite TUI with Ink + ship alpha-ready onboarding


### Bug Fixes

* harden first-deploy claim, sync whitelist, live MC version, nav clip


### Documentation

* add atlas deploy guide and standalone compose file

## 0.4.0 (2026-05-25)


### Features

* cli updates

## 0.3.0 (2026-05-25)


### Features

* **cli:** onboarding flow for first-run beacon

## 0.2.0 (2026-05-20)


### Features

* **atlas:** polish explorer + beacon profile


### Refactoring

* **cli:** cut admin-rpc / atlas commands; focus on host ops
* **cli:** focus the CLI on host ops

## 0.1.0 (2026-05-20)


### Features

* /join mobile polish — gyro tilt, motion toggle, layout fixes
* /today server activity stream with filter tabs
* add approval-aware join instructions
* add beacon cli foundation
* add global chat with floating Minecraft-cube bubble
* add invite link admin controls
* add join invite onboarding
* add live player presence
* add live server status
* add onboarding settings
* **admin:** /admin command center + operations runtime + lifecycle.restart backend
* **admin:** lifecycle UI + version/settings recreate + in-game warning
* **admin:** server mod apply history with one-click rollback
* **admin:** server-side mods catalog — Modrinth client + read-only /admin/mods
* **admin:** world backup primitive — save-safe tar via operations runtime
* Atlas map waypoints + 3D beacon cursor
* **atlas:** full-screen globe server browser
* **atlas:** magical beacon-onboarding experience
* **atlas:** public-site design refresh — Landing page
* **atlas:** solidify @beacon/protocol + beacon-side heartbeat publisher
* **atlas:** the Atlas server browser (/servers)
* **atlas:** the public Beacon profile page (/b/[slug])
* auth screen sweep — reduced-motion-safe /pending entry
* **auth:** drop email/magic-link, switch to username + password
* backup remotes, schedules, and in-game announcements
* Beacon Atlas public directory foundation
* Beacon brand rename + live activity feed
* block-aesthetic map loader + sidebar World Pulse
* bridge web chat to Minecraft and start the activity pipeline
* bring auth screens in line with the /join design
* cinematic /join onboarding — 3D ticket + rip animation
* cinematic /join onboarding — 3D ticket, rip animation, dev seeding
* client mod profile builder + .mrpack download
* **cli:** rebuild the TUI as a persistent dashboard
* custom-domain ingress mode for the dashboard
* **design:** block & pixel refresh + home dashboard + chat polish
* drop the sparkle-plus from the beacon wordmark
* harden beacon CLI workflows
* improve Atlas globe placement
* improve server mod management
* **leaderboards:** add /leaderboards with stats-file ingest
* live status card on player profiles
* live World Pulse + player vitals
* **map:** cinematic 3D initial camera framing for /map + home preview
* Minecraft icon set + mc-icons skill
* mobile-friendly inputs across auth screens
* loader control and full server settings
* **profile:** add /players/[username] player profile pages
* roll out the Beacon ziggurat brand mark
* server snapshots with scoped restore
* stabilize invite schema and dev workflow
* **summary:** /today + /today/[date] + profile streak/recap
* **summary:** daily-summary generator + 00:05 UTC scheduler
* **web:** surface lifetime stats on the player profile


### Bug Fixes

* harden invite approval flow
* harden mod apply operations
* make map fill narrow viewports
* **map:** zoom default close enough to actually see freshly-rendered spawn
* repair Minecraft-to-web chat ingestion
* repair stale chat-ingest rotation test
* restore Safari pointer clicks on the /join ticket
* roll back a failed loader switch and pre-check loader compatibility
* **ui:** spinner icons spin flat instead of flipping edge-on


### Performance

* cache, consolidate, and stream the web dashboard


### Refactoring

* map
* rebuild web design system on Tailwind v4 + shadcn primitives
* rename whitelist → allowlist and lead home with live presence


### Documentation

* add production deployment runbook for release images
* custom domain guide + OSS-ready README pass
* plan minecraft social server pivot
* **readme:** swap footer attribution for a generic heart line
* rebrand to thoughts-on-things/beacon and refresh for alpha
* record /today sweep + icon-family decision
* spruce up README for public alpha
* sync baseline with implementation
* update mod and onboarding plan


### Chores

* reset to 0.x for alpha (Release-As: 0.1.0)

## Changelog

This file is generated by [release-please](https://github.com/googleapis/release-please).
Entries land here when a Release PR is merged. See [docs/RELEASING.md](docs/RELEASING.md).
