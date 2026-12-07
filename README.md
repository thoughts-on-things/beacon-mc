<div align="center">

<a href="https://beacon-mc.io">
  <img src=".github/assets/hero.webp" width="100%" alt="Beacon: Minecraft servers, run by real people. A pixel-art globe where every light is a self-hosted beacon." />
</a>

<br />

[![CI](https://github.com/thoughts-on-things/beacon-mc/actions/workflows/ci.yml/badge.svg)](https://github.com/thoughts-on-things/beacon-mc/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/thoughts-on-things/beacon-mc?sort=semver&label=release&color=4ade80)](https://github.com/thoughts-on-things/beacon-mc/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-64789c.svg)](./LICENSE)

**[Website](https://beacon-mc.io)** ·
**[Docs](https://beacon-mc.io/docs)** ·
[Get started](https://beacon-mc.io/docs/getting-started) ·
[Changelog](https://beacon-mc.io/changelog) ·
[Architecture](./ARCHITECTURE.md) ·
[Contributing](./CONTRIBUTING.md)

</div>

<br />

**Beacon is free, open-source, self-hosted Minecraft for friends.** One command sets up a server
with a private dashboard for invites, the allowlist, a live 3D map, chat,
backups, mods and server settings. Players sign in with their Minecraft
account, and nobody ever needs to touch RCON or `docker compose`.

Each self-hosted server is called a **beacon**. You can keep yours private, or
list it on [Beacon Atlas](https://beacon-mc.io), the public directory, so
players can find it.

<p align="center">
  <img src=".github/assets/readme/demo.webp" width="100%" alt="A tour of a beacon's dashboard: the home page over a live 3D map of the world, zooming into the terrain, the leaderboards and the admin server status page." />
</p>

## Choose your path

| I want to… | Start here |
| --- | --- |
| **Run a server for my friends** | [Getting started](https://beacon-mc.io/docs/getting-started) |
| **Put it on a VPS or my own domain** | [Deploy guides](https://beacon-mc.io/docs/deploy) · [Networking](https://beacon-mc.io/docs/networking) |
| **Find a server to play on** | [Browse Beacon Atlas](https://beacon-mc.io) |
| **Play with one click** | [Beacon Launcher](https://beacon-mc.io/download) for Windows, macOS and Linux |
| **Hack on Beacon** | [Develop](#develop) · [CONTRIBUTING.md](./CONTRIBUTING.md) |

## Quick start

You need a Linux host with Docker and Node.js 20+.

```sh
curl -fsSL https://beacon-mc.io/install.sh | sh
beacon   # guided setup, then deploy into ~/.beacon
```

The CLI walks you through the server, the address players use (a Tailscale URL
or your own domain) and the first admin account, then starts the stack from
prebuilt images. Upgrades are one command:

```sh
beacon upgrade
```

Everything else, from backups to voice chat, is in the
[operator docs](https://beacon-mc.io/docs).

## What you get

| | |
| --- | --- |
| **Invite-only by default** | Share invite codes, review requests, and Beacon keeps the Minecraft allowlist in sync. |
| **Minecraft sign-in** | Players log in with their Minecraft account. You never set up OAuth apps, passwords or email. |
| **A live 3D map** | Every world is rendered with [Vantage](https://github.com/thoughts-on-things/vantage-mc) and explorable in the browser. |
| **The whole server, in a browser** | Console, settings, worlds, mods and loadouts, snapshots with scoped restore, performance, and an audit log of every privileged action. |
| **A home for players** | Live feed, chat bridged to the game, leaderboards, player profiles and waypoints. |
| **Mods without the busywork** | Modrinth and CurseForge catalogs, custom server mods, and generated client packs players install in one click. |
| **Safe by design** | The public web app can't reach Docker or RCON. Every privileged action goes through a private, audited RPC service. |
| **Optional public listing** | Publish to Beacon Atlas with a small public heartbeat. The Atlas never reads your world, database or chat. |

<table>
  <tr>
    <td width="50%" valign="top">
      <img src=".github/assets/readme/map.webp" alt="The live 3D map of a world, streaming in the browser with biome, lighting and quality controls." />
      <p align="center"><b>Live 3D map</b><br />Explore every world in the browser, rendered with Vantage.</p>
    </td>
    <td width="50%" valign="top">
      <img src=".github/assets/readme/leaderboards.webp" alt="Leaderboards showing current champions for playtime, advancements, mob kills, deaths, distance and blocks mined." />
      <p align="center"><b>Leaderboards</b><br />Playtime, advancements, mob kills and more, straight from Minecraft stats.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src=".github/assets/readme/today.webp" alt="The Chronicle's live feed of today's milestones, deaths, joins and server broadcasts." />
      <p align="center"><b>Chronicle</b><br />A live story of the server, with a daily recap.</p>
    </td>
    <td width="50%" valign="top">
      <img src=".github/assets/readme/console.webp" alt="The admin console streaming live server output, with quick commands and an audited command line." />
      <p align="center"><b>Console</b><br />A live RCON console where every command is audited.</p>
    </td>
  </tr>
</table>

<p align="center">
  <img src=".github/assets/readme/mobile.webp" width="260" alt="The beacon home page on a phone, with the live map and a Play button." />
  <br />
  <sub>Works just as well on a phone.</sub>
</p>

## How it works

```mermaid
flowchart LR
    player(["Player's browser"])
    ingress["Tailscale Funnel<br/>or Caddy (your domain)"]
    web["<b>web</b><br/>Next.js dashboard<br/><i>unprivileged</i>"]
    rpc["<b>admin-rpc</b><br/>Hono<br/><i>owns Docker, RCON, backups, map</i>"]
    mc[("<b>minecraft</b><br/>game server")]
    atlas{{"Beacon Atlas"}}

    player -- HTTPS --> ingress --> web
    web -- "HTTP + bearer<br/>(compose network only)" --> rpc
    rpc -- "Docker, RCON" --> mc
    rpc -. "optional heartbeat" .-> atlas
```

`web` is the only public service and holds no privileged access. `admin-rpc`
owns the Docker socket, RCON, the allowlist, backups and the map renderer, and
only `web` can reach it. [ARCHITECTURE.md](./ARCHITECTURE.md) covers the
security boundary, data model and auth flow in depth.

## Repository

| Path | What it is |
| --- | --- |
| [`apps/web`](./apps/web) | The beacon dashboard (Next.js) |
| [`apps/admin-rpc`](./apps/admin-rpc) | Private service that owns Docker, RCON, backups and the map |
| [`apps/launcher`](./apps/launcher) | Beacon Launcher, the desktop app for one-click play (Tauri) |
| [`packages/cli`](./packages/cli) | `beacon`, the operator CLI |
| [`packages/shared`](./packages/shared) | Database schema, shared services and the RPC contract |
| [`packages/beacon-protocol`](./packages/beacon-protocol) | Wire contract between a beacon and Beacon Atlas (npm) |
| [`packages/minecraft`](./packages/minecraft) | Minecraft login, identity, skin and server-ping helpers (npm) |
| [`packages/launch`](./packages/launch) | The launch engine behind the launcher |
| [`packages/ui`](./packages/ui) | Shared design system (npm) |
| [`packages/site`](./packages/site) | Docs, changelog and installers as one versioned package (npm) |
| [`site/docs`](./site/docs) | Operator docs, published at [beacon-mc.io/docs](https://beacon-mc.io/docs) |
| [`docs`](./docs) | Engineering notes: [auth broker](./docs/AUTH_BROKER.md), [CLI](./docs/CLI.md), [deploy](./docs/DEPLOY.md), [releasing](./docs/RELEASING.md) |

Beacon Atlas itself is run by the Beacon project and is not part of this
repository. Beacons talk to it only through
[`@thoughts-on-things/beacon-protocol`](./packages/beacon-protocol) and the
[auth broker contract](./docs/AUTH_BROKER.md). The packages marked npm are
published as `@thoughts-on-things/beacon-*` with every release
([RELEASING.md](./docs/RELEASING.md#npm-packages)).

## Develop

You need Node.js 26, pnpm, Docker and [`just`](https://just.systems).

```sh
pnpm install
just dev        # Minecraft + admin-rpc + web on http://localhost:3000, seeded
just down       # stop the stack and wipe its local state
```

`just dev` builds the production-shaped stack from your checkout and seeds five
debug personas plus realistic activity, so every screen works on first load.
Switch personas from the debug menu in the corner. Before you open a PR:

```sh
pnpm typecheck && pnpm lint && pnpm test
```

[CONTRIBUTING.md](./CONTRIBUTING.md) has the workflow, and
[AGENTS.md](./AGENTS.md) is the detailed handbook for the dev stack, the design
system and the conventions that keep the privilege boundary intact.

## Security

Please report vulnerabilities privately. See [SECURITY.md](./SECURITY.md).

## License

Beacon is open source under the [Apache License 2.0](./LICENSE).
"Beacon" and the Beacon logo are trademarks of
[ThoughtsOnThings LLC](https://thoughtsonthings.io).
