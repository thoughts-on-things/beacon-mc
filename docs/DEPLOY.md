# Deploying a beacon

How to stand up and update a beacon on a production host using the prebuilt
GHCR release images. The Beacon CLI drives this whole flow.

For the public operator funnel, Atlas points prospective hosts to
`/launch` ("List a beacon"). That page walks operators through this CLI/VPS path
(plus an optional connect-account deploy when the Atlas has provisioning turned on).

For how those images are produced, see [RELEASING.md](RELEASING.md). The Atlas
(the public directory at `beacon-mc.io`) is operated by the Beacon project, not
part of a beacon stack — beacon operators never deploy it.

## How it works

`docker-compose.release.yml` overlays `docker-compose.yml` and swaps each
beacon service's `build:` block for a prebuilt image (the host is
`BEACON_IMAGE_REGISTRY`, default `registry.beacon-mc.io`):

- `registry.beacon-mc.io/thoughts-on-things/beacon/web`
- `registry.beacon-mc.io/thoughts-on-things/beacon/admin-rpc`

`beacon up` applies the overlay, pulls the images, and recreates the stack.
The `minecraft`, `tailscale`, and `caddy` services come from upstream images
and are unchanged.

> Beacon Atlas (the public directory at beacon-mc.io) is run by the Beacon
> project. It is not a service on a beacon and is not part of this repository.

App version is decoupled from the orchestration. `BEACON_VERSION` in `.env`
picks the release (e.g. `1.0.0`); the compose files are version-agnostic. The
registry host is parameterized too — `BEACON_IMAGE_REGISTRY` (default
`registry.beacon-mc.io`, Beacon's own registry; serves anonymous pulls) swaps
where the images are pulled from, e.g. back to `ghcr.io`.

## Prerequisites

- An ARM64 or x86_64 Linux host. Release images ship for `linux/amd64` and
  `linux/arm64`. Production targets an Oracle Cloud A1.Flex.
- One inbound Minecraft TCP port per beacon open at the host firewall and
  cloud security list. The first beacon normally uses `25565`; additional
  beacons use the next available ports unless `--mc-port` is passed.
- Docker Engine and Docker Compose v2.24+ (the overlay needs the `!reset` tag,
  added in 2.24).
- Node.js 20+ (to run the `beacon` CLI).
- No registry login: Beacon's images are anonymous-pull from
  `registry.beacon-mc.io` (and public on GHCR). A credential is only needed for a
  private fork or pinned private images.
- The Beacon CLI installed via the public installer (see below).

## First-time setup

```sh
curl -fsSL https://beacon-mc.io/install.sh | sh
beacon                 # creates and deploys ~/.beacon
beacon status
```

`beacon` runs guided onboarding in `~/.beacon` by default, writes compose files, generates local
secrets, pins the release in Details, deploys, and waits for readiness. On a
new beacon, the Done screen shows a one-time `/claim?token=...` URL; open it
to create the first admin account.

### Private images (optional)

The default registry (`registry.beacon-mc.io`) and the public GHCR images both
serve anonymous pulls, so no login is needed. You only need a credential for a
private fork or pinned private images — e.g. a GHCR
[classic Personal Access Token](https://github.com/settings/tokens) with
`read:packages` scope when `BEACON_IMAGE_REGISTRY=ghcr.io` points at private
packages:

```sh
echo <TOKEN> | docker login ghcr.io -u <github-username> --password-stdin
```

This writes the credential to `~/.docker/config.json` and survives reboots.
One-time per host.

### Configure `.env`

Onboarding writes `.env` with generated secrets and your selected
`BEACON_VERSION`. The guided setup also collects:

- `PUBLIC_APP_URL`
- `TS_AUTHKEY` (Tailscale mode) or `BEACON_DOMAIN` (custom-domain mode)
- `MC_IMAGE` (explicit itzg image tag or digest; defaults to `itzg/minecraft-server:java25`)
- `MC_VERSION` (explicit Minecraft release; defaults to `26.3`)
- `BEACON_INSTANCE` / `COMPOSE_PROJECT_NAME` (unique Docker identity for this
  beacon)
- `MC_HOST_PORT` (host TCP port published to players)
- `MC_PUBLIC_HOST` (optional, if players connect through a custom hostname)
- `MC_SMART_SLEEP_SECONDS` (defaults to `60`; pauses empty servers on every
  supported Minecraft version and wakes automatically when a player connects;
  `0` disables it)

`BOOTSTRAP_ADMIN_USERNAME` is only an operator-facing hint in the generated
configuration. First-admin creation is gated by the claim URL printed by
`admin-rpc`, not by opening `/sign-in`.

Leaving `BEACON_VERSION` unset tracks the `latest` tag. Fine for staging,
risky for production. Pin an explicit version so a deploy is reproducible and
a rollback is unambiguous.

### Multiple beacons

Run one `beacon create` per deployment directory:

```sh
beacon create ~/beacons/survival --yes --app-url https://survival.<tailnet>.ts.net \
  --tailscale-auth-key tskey-... --public-host play.example.com
beacon create ~/beacons/creative --yes --app-url https://creative.<tailnet>.ts.net \
  --tailscale-auth-key tskey-... --public-host play.example.com
```

The CLI derives unique Docker project/container names from each directory and
auto-picks Minecraft ports from `25565` upward. Bare `beacon` opens the TUI and
lets you switch active beacons with `b`; scripted commands use `--dir`.
Pass `--mc-image` and `--mc-version` when an existing world needs a different
Java/Minecraft pair.

### Verify

```sh
beacon doctor
beacon status
beacon logs tailscale    # or: beacon logs caddy
```

First boot generates the Minecraft world (~30s on a recent host, up to 90s on
a small VPS).

If the first-admin URL was missed before claim, run `beacon restart`, then
`beacon logs admin-rpc`, and open the latest `ADMIN CLAIM LINK`. A restart
rotates any previous unclaimed URL.

## Updating

Once a newer version has been published (see [RELEASING.md](RELEASING.md)):

```sh
beacon upgrade 1.1.0 --yes
```

`beacon upgrade` updates `BEACON_VERSION`, pulls the new images, and recreates
only the containers whose image changed. The world in `./data/` is a bind
mount and is untouched.

If the CLI itself changed between releases, rerun the installer before
upgrading.

## Rolling back

Image tags are immutable per version, so a rollback is exact:

```sh
beacon upgrade 1.0.0 --yes
```

If a release changed on-disk data and you need to roll the world back too,
open `beacon admin`, go to the snapshots page, and restore a snapshot taken
before the upgrade.

## What `beacon up` actually runs

```sh
docker compose -f docker-compose.yml -f docker-compose.release.yml pull
docker compose -f docker-compose.yml -f docker-compose.release.yml up -d
```

The release overlay is what turns the build-from-source services into
pull-the-image services.

## Troubleshooting

- **`denied` / `unauthorized` on pull**: host isn't logged in to GHCR, or the
  token lacks `read:packages`, or it expired. Rerun the `docker login` step.
- **`manifest unknown` on pull**: `BEACON_VERSION` points at a tag that was
  never published. Check the
  [releases](https://github.com/thoughts-on-things/beacon-mc/releases) page; the
  value must match a release version exactly, no `v` prefix.
- **Overlay fails to parse (`!reset`)**: Docker Compose is older than 2.24.
  Upgrade Compose.

## See also

- [RELEASING.md](RELEASING.md): how releases and images are produced.
- [CLI.md](CLI.md): CLI install, upgrade, and command reference.
- [../README.md](../README.md): stack overview, backups, network setup.
