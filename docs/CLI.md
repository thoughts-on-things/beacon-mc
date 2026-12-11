# Beacon CLI

The Beacon CLI installs and operates a beacon on a VPS: one Minecraft server
plus its web app. It creates the deployment directory, generates secrets,
checks the host, and wraps Docker Compose behind `beacon`.

The CLI is intentionally scoped to **host operations**: deploy, update, start,
stop, inspect, open. Day-to-day admin — people, invites, snapshots, audit,
directory listing, server settings — lives in the web dashboard. Run
`beacon admin` to open it.

## Install

No GitHub token required — Beacon's images are public on GHCR. You need
**Docker** and **Node.js 20+** on the host (Docker is required to run a beacon
anyway).

```sh
curl -fsSL https://beacon-mc.io/install.sh | sh
```

Windows PowerShell:

```powershell
irm https://beacon-mc.io/install.ps1 | iex
```

The installer pulls the public `cli` image
(`registry.beacon-mc.io/thoughts-on-things/beacon/cli`, Beacon's own registry;
anonymous) and extracts the prebuilt CLI onto the host — no `npm install`, no
release-asset download. On POSIX hosts it lands under `~/.local/share/beacon-cli` with
`beacon` linked into `~/.local/bin`; on Windows it lands under
`%LOCALAPPDATA%\Programs\beacon-cli` with `beacon.cmd` linked into the user PATH.
The hosted scripts default to the current release; override with
`BEACON_CLI_VERSION`.

If `~/.local/bin` isn't on `PATH`:

```sh
export PATH="$HOME/.local/bin:$PATH"
```

**Pin a specific CLI release:**

```sh
curl -fsSL https://beacon-mc.io/install.sh | BEACON_CLI_VERSION=0.31.1 sh
```

```powershell
$env:BEACON_CLI_VERSION = "0.31.1"; irm https://beacon-mc.io/install.ps1 | iex
```

**Overrides** (custom registries / forks): `BEACON_IMAGE_REGISTRY` swaps the
registry host (default `registry.beacon-mc.io`, Beacon's own registry; set to
`ghcr.io` to fall back to GHCR); `BEACON_REPO` and
`BEACON_CLI_IMAGE_REPO` point the installer at a different repo entirely;
`BEACON_INSTALL_DIR` / `BEACON_BIN_DIR` change the install location.

## Host your first beacon

### Interactive (recommended)

Run `beacon`. The onboarding wizard creates and operates `~/.beacon` by
default:

```sh
beacon
```

Six steps with live progress: **Preflight → Mode → Details →
Review → Deploy → Done.** Docker is probed before you fill in a single field;
the Review step scans for conflicting files and blocks deploy if any are found;
Deploy streams `docker compose pull` + `up -d` and waits for health. On
success, the app, admin, and one-time first-admin claim URLs are printed on
the done screen. Open the claim URL to create the first admin account.

Key shortcuts during onboarding:

| Key | What it does |
| --- | --- |
| `Tab` | Move between fields, choices, and action buttons |
| `Enter` | Activate the focused choice or action button |
| `Esc` | Go back one step |
| `PgUp` / `PgDn` | Page compact-terminal content when the scroll rail is visible |
| `r` | Re-run preflight (Preflight screen) or retry deploy (Failed screen) |
| `Ctrl+A` | Toggle advanced fields (Details screen) |
| `q` | Quit from the Done or Failed screen |

On the Details screen, the Minecraft version and image fields are editable
search boxes. Type part of a known version or Java image tag, then press
`Enter` on the top suggestion to apply the matching `MC_VERSION`/`MC_IMAGE`
pair together. The recommended new-server pair is `26.3` with
`itzg/minecraft-server:java25`.

Use `--dir` to override the default project directory:

```sh
beacon --dir ~/beacon
```

### Scripted / non-interactive

For automation, CI, or reproducible production setups, use `beacon create`
with `--yes` and explicit flags:

```sh
beacon create --yes \
  --app-url https://mc.<tailnet>.ts.net \
  --tailscale-auth-key tskey-...
beacon doctor
beacon up
beacon status
```

Non-interactive creation fails before writing any files if required values are
missing. The CLI writes concrete Minecraft runtime pins by default:
`MC_IMAGE=itzg/minecraft-server:java25` and `MC_VERSION=26.3`. Override
`--mc-image` and `--mc-version` for an existing world or a loader/plugin stack
that needs an older Java/Minecraft pair.

Omit `--mc-port` to let the CLI pick the first available port from `25565`
upward. Pass `--instance <name>` when you want a specific Docker project /
container prefix; otherwise the name is derived from the deployment directory.

After the initial `beacon up`, copy the printed `Claim admin` URL. If it was
missed before an account was created, restart the unclaimed service with
`beacon restart`, then run `beacon logs admin-rpc` and open the latest
`ADMIN CLAIM LINK`; restarting rotates an unclaimed token.

### Ingress modes

`--mode` picks how the dashboard is reached. Default is `tailscale`.

```sh
# Scripted custom domain: Caddy terminates TLS for the app URL's domain.
beacon create ~/beacon --yes --mode custom --app-url https://friends.beacon-mc.io \
  --acme-email ops@example.com \
  --mc-image itzg/minecraft-server:java25 --mc-version 26.3
```

In `custom` mode, no Tailscale auth key is needed. The CLI sets
`COMPOSE_PROFILES=custom-domain` and derives `BEACON_DOMAIN` from `--app-url`.
The host needs inbound TCP 80 + 443. See [CUSTOM_DOMAIN.md](CUSTOM_DOMAIN.md).

### Multiple beacons on one VPS

Create each beacon in its own directory. The CLI writes a unique
`BEACON_INSTANCE`, `COMPOSE_PROJECT_NAME`, container-name set, and Minecraft
host port, then registers the project for the TUI.

```sh
beacon create ~/beacons/survival --yes \
  --app-url https://survival.<tailnet>.ts.net \
  --tailscale-auth-key tskey-... \
  --public-host play.example.com \
  --mc-image itzg/minecraft-server:java25 \
  --mc-version 26.3

beacon create ~/beacons/creative --yes \
  --app-url https://creative.<tailnet>.ts.net \
  --tailscale-auth-key tskey-... \
  --public-host play.example.com \
  --mc-image itzg/minecraft-server:java25 \
  --mc-version 26.3
```

Run `beacon` with no args to open the fleet TUI. Press `b` to switch the active
beacon; commands run against the selected project. Direct commands still accept
`--dir <path>` for scripts.

### What `beacon create` writes

- `.env` with generated `MC_RCON_PASSWORD`, `ADMIN_RPC_TOKEN`,
  `BEACON_SESSION_SECRET`, `BEACON_AUTH_ISSUER` (the Atlas login broker),
  `BEACON_INSTANCE`, `COMPOSE_PROJECT_NAME`, and `COMPOSE_PROFILES` for the
  chosen ingress. `BEACON_AUTH_CLIENT_ID`/`BEACON_AUTH_CLIENT_SECRET` start empty
  and are filled by `beacon auth register` (run automatically on `beacon up`).
- `docker-compose.yml`
- `docker-compose.release.yml`
- `tailscale-serve.json`
- `Caddyfile`
- `.gitignore`
- a short project README

## Upgrade the CLI

`beacon upgrade` self-updates the CLI to the release you pick (see below), so
you rarely do this by hand. To update it directly, rerun the installer:

```sh
curl -fsSL https://beacon-mc.io/install.sh | sh
```

```powershell
irm https://beacon-mc.io/install.ps1 | iex
```

Replaces the CLI install directory. Existing beacon deployment directories are
untouched.

## Commands

| Command | Purpose |
| --- | --- |
| `beacon` | First-run onboarding wizard if unconfigured; maintenance dashboard otherwise |
| `beacon create [dir] --yes ...` | Non-interactively write deployment files for automation |
| `beacon doctor` | Check Docker, compose files, required env, and stale compose templates |
| `beacon up` | Preflight, pull images, start the beacon, wait for readiness (whole fleet by default) |
| `beacon upgrade [version]` | Pick/pin a release, self-update the CLI, refresh templates, pull, recreate changed services (whole fleet by default) |
| `beacon pull` | Pull pinned release images without restarting (whole fleet by default) |
| `beacon restart` | Recreate every service so `.env` edits and refreshed compose templates take effect (whole fleet by default) |
| `beacon down` | Stop and remove containers (whole fleet by default) |
| `beacon status` | Probe compose state, admin-rpc, web, Minecraft (whole fleet by default) |
| `beacon logs [service]` | Print recent stack logs |
| `beacon move <dest>` | Move this beacon's project dir (world + backups) to a new path on the same host, then restart it |
| `beacon config export\|validate\|plan\|apply\|schema` | Manage loadouts, backups, map and chat settings from a `beacon.yaml` file through the beacon's token API ([site/docs/manage/config-as-code.mdx](../site/docs/manage/config-as-code.mdx)) |
| `beacon open` | Open the beacon web app |
| `beacon admin` | Open the admin console |
| `beacon auth register [--force]` | Register this beacon with the Atlas Minecraft-login broker; writes its client credentials to `.env` (run automatically on `beacon up`) |
| `beacon auth sync` | Update the Atlas registration's redirect URI after changing `PUBLIC_APP_URL` |
| `beacon auth rotate-secret` | Rotate the beacon's Atlas client secret |
| `beacon auth status` | Show the beacon's Atlas auth registration + broker reachability |

The fleet lifecycle commands — `beacon up`, `down`, `pull`, `restart`,
`status`, and `upgrade` — operate on **every registered beacon on the host** by
default, so a single `beacon up` brings the whole fleet online, `beacon down`
stops it, and `beacon upgrade` moves the whole fleet to one release. Pass
`--dir <path>` to target one deployment instead. When no beacons are registered
yet they fall back to `~/.beacon`. For `upgrade` the release is resolved once
(one picker, one self-update of the host CLI) and then applied to each beacon in
turn, each with its own health-gated rollback so a bad release on one beacon
can't take down the rest. Per-beacon commands (`logs`, `open`, `admin`, `nuke`,
`doctor`, `move`) always target a single beacon (`~/.beacon` unless `--dir` is
given); use bare `beacon` to switch between registered deployments in the TUI.

`beacon status --json` is for scripts and stays single-beacon (one object for
the `--dir`/default beacon). `--no-color` is for log pipelines that don't
handle ANSI.

`beacon logs` prints the latest 200 lines per service and exits. `--follow`
streams, `--tail <lines>` changes the window, `--since <duration>` uses
Docker's time filter.

### Moving a beacon to another disk

`beacon move <dest>` relocates a beacon's project directory to a new path on the
**same host** — the usual reason being a full boot disk and a roomier data
volume (e.g. `beacon move /srv/survival` after the default `~/.beacon` filled
the root partition). It stops the stack, moves the directory (an atomic rename
on the same filesystem, an `rsync -aHAX` copy + source delete across
filesystems), rewrites `BEACON_PROJECT_DIR`, updates the project registry, and
brings the stack back up at its new home. Moving the default `~/.beacon` leaves
a symlink behind so bare `beacon` keeps resolving (`--no-link` to skip).

What moves with the directory: the compose files, `.env`, and the `data/`
(world + logs) and `backups/` bind mounts — the big, precious data. What does
**not** move: the named Docker volumes (`map-output` tiles, `web-data` sqlite,
caddy/tailscale state) and images. Those are keyed off the pinned
`COMPOSE_PROJECT_NAME`, so the restarted stack re-attaches the exact same
volumes by name — no data lost — but they stay physically in Docker's data-root
(`/var/lib/docker`). When the move crosses to a different filesystem, the
command prints the steps to relocate Docker's data-root too, which is what
carries `map-output` and the images onto the new disk. Use `--dry-run` to see
the plan first, `--yes` to skip the prompt, `--no-start` to leave it stopped.

### What's NOT in the CLI

Anything that's an operation on running game state belongs to the web admin,
not the CLI:

- People, invites, allowlist
- Snapshots, backup remotes, schedules, announcements
- Audit log, in-flight operations, lifecycle warnings
- Atlas directory listing (the public server-directory publish)
- Server settings, mods, rules

Open `beacon admin` and use the dashboard. Doing those things through the CLI
turned out to be a thin re-skin of the web UI without the safety affordances
the web has (typed forms, role checks, audit attribution by signed-in user).

`beacon config` is not an exception to that: it doesn't run privileged
operations itself. It sends a reviewed `beacon.yaml` to the beacon's token API,
which applies it through the same verbs, role checks and audit log as the
dashboard.

### `beacon` with no args

Behaviour depends on whether the default project directory (`~/.beacon`, or
the directory passed with `--dir`) is configured:

- **Unconfigured, no registered projects** (no compose files, or required
  `.env` values missing) → launches the **first-run onboarding wizard** (see
  [Host your first beacon](#host-your-first-beacon)).
- **Unconfigured default dir, registered projects exist** → opens the fleet
  dashboard on a known beacon.
- **Configured project** → opens the maintenance **dashboard**. Live health
  chips at the top, command palette at `/`, project switcher at `b`, full
  keyboard.

Both modes require stdin/stdout to be TTYs. In a non-TTY context (piped
output, CI), `beacon` prints help text and exits. For the dashboard on a
configured project, `BEACON_TUI=plain beacon` drops into a plain readline
menu instead of the full TUI — useful over SSH when the terminal emulator
misbehaves. There is no plain fallback for onboarding; use `beacon create
--yes` for non-interactive first-run.

### Strictness

`beacon status` is stricter than `docker compose ps`: it fails if compose
files or env values are missing, if the selected ingress service is absent,
if a healthchecked service is unhealthy, or if web / admin-rpc / Minecraft
probes can't reach the stack.

## Upgrade and rollback

```sh
beacon upgrade 1.2.0 --yes     # apply
beacon upgrade 1.1.0 --yes     # roll back to a prior version
```

`beacon upgrade` writes `BEACON_VERSION`, pulls the target images, and waits
for readiness. Without `--yes` it prints the plan. `--no-restart` updates the
pin and pulls without recreating containers.

Upgrade also re-renders the generated compose files (`docker-compose.yml`,
`docker-compose.release.yml`, `tailscale-serve.json`, `Caddyfile`) from the
running CLI's bundled templates. The CLI scaffolds these once at create time
and never edited them on upgrade before, so an install set up by an older CLI
could keep stale compose YAML — missing newer service or env wiring — even after
its images were upgraded (this is how a private install ends up with no
`GH_TOKEN` passed to `admin-rpc`). Your `.env`, world data, and backups are
never touched. If the upgrade fails its health gate, the previous compose files
are restored alongside the previous image so the rollback returns to a known-good
stack. `beacon doctor` flags this drift, and `beacon restart` heals it without
changing the pinned version.

`beacon up` runs the same preflight before touching the stack and waits for
readiness. `--no-wait` skips the wait; `--wait-timeout <seconds>` extends it
(useful for slow first-world generation on small hosts).

If readiness fails, the CLI prints service-specific next checks:
`beacon logs minecraft` for first-boot/world issues, `beacon logs admin-rpc`
for RCON or Docker socket problems, `beacon logs web` for dashboard boot, and
ingress checks for Tailscale or Caddy.

## Release pinning

`BEACON_VERSION` is always a concrete release — the moving `latest` tag is
rejected because it hides which version is running and breaks the Updates
page's "is an update available?" check. `beacon create` defaults
`BEACON_VERSION` to the running CLI's own version (the CLI and the service
images ship in lockstep), and `--beacon-version latest` is refused. Pin a
specific release explicitly when needed:

```sh
beacon create ~/beacon --yes --app-url https://mc.<tailnet>.ts.net \
  --tailscale-auth-key tskey-... \
  --mc-image itzg/minecraft-server:java25 \
  --mc-version 26.3 \
  --beacon-version 0.23.0
```

`beacon doctor` warns (without failing) when an install is on `latest` or
unset.

### Upgrading

`beacon upgrade` with no version opens an interactive picker of published
releases (newest stable pre-selected). Confirming a version updates the host
`beacon` CLI to that release, then re-runs the upgrade with the new binary so
the matching compose templates deploy — keeping the CLI, the images, and the
generated compose files on the same version. Pass a concrete version
(`beacon upgrade 0.23.0`) to skip the picker. The web Updates page's one-click
upgrade drives the same flow through a helper container.

Because the CLI is the source of the compose templates, upgrade and restart
re-render the generated files (see [Commands](#commands)) so an install
scaffolded by an older CLI picks up new service/env wiring instead of silently
keeping stale YAML.

## Maintainer checks

CI runs:

```sh
pnpm --filter @beacon/cli smoke
pnpm --filter @beacon/cli pack:release
```

For local TUI work, run `node packages/cli/dist/index.js` in a real terminal
and verify the dashboard opens.

The CLI is distributed as the public `cli` GHCR image: the installers at
`https://beacon-mc.io/install.sh` and `https://beacon-mc.io/install.ps1` pull it
and extract the prebuilt app. The Atlas serves those installers (with the current
version injected) and the release feed at `/api/releases`, all baked from the
bundled `CHANGELOG.md` — no token, no GitHub call. `pack:release` still writes
`beacon-cli.tgz` tarballs under `packages/cli/dist-artifacts/` (npm consumers,
archival); see [RELEASING.md](RELEASING.md) for the asset table.
