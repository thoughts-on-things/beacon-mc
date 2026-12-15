# Releasing

How a change gets from a merged PR to running on a beacon.

## TL;DR

```mermaid
flowchart LR
    pr["Conventional Commit PRs<br/>squash-merged to main"] --> rp["release-please<br/>Release PR"]
    rp -- merge --> tag["vX.Y.Z tag +<br/>GitHub Release"]
    tag --> img["web, admin-rpc, cli images<br/>→ GHCR"]
    tag --> cli["CLI tarball<br/>→ Release + downloads"]
    tag --> npm["npm packages<br/>@thoughts-on-things/beacon-*"]
    tag -.-> app["Launcher bundles<br/>(when enabled)"]
    img --> mirror["Mirror to<br/>registry.beacon-mc.io"]
    mirror --> atlas["notify-atlas<br/>→ Atlas bumps and redeploys"]
    npm --> atlas
    mirror --> host["beacon upgrade<br/>on each host"]
```

1. Land work as Conventional Commit PRs (squash-merged; the PR title becomes
   the commit).
2. [`release-please`](https://github.com/googleapis/release-please) keeps an
   open **Release PR** that bumps the version and writes `CHANGELOG.md`.
3. Merge the Release PR. A `vX.Y.Z` tag and GitHub Release are created, and
   the `Release` workflow publishes the container images, the CLI, the npm
   packages and (when enabled) the desktop launcher.
4. On a host: `beacon upgrade <version>` pulls the new images and restarts
   the stack. Runbook: [DEPLOY.md](DEPLOY.md).

## Conventional Commits

Squash-merge is the only enabled merge method, and the squash commit takes
the **PR title** verbatim, so the PR title *is* the commit message
release-please reads. The `PR Title` workflow enforces the format on every
PR.

| Type | Use for | Release effect |
| ---- | ------- | -------------- |
| `feat` | New feature | minor bump, in changelog |
| `fix` | Bug fix | patch bump, in changelog |
| `feat!` / `BREAKING CHANGE:` footer | Breaking change | minor bump while pre-1.0, in changelog |
| `perf`, `docs`, `refactor`, `build`, `revert` | Other notable changes | shown in changelog; don't trigger a release |
| `chore`, `ci`, `test`, `style` | Housekeeping | no release, hidden from changelog |

Scopes are optional and free-form: `feat(admin): ...`.

## Versioning

[Semantic Versioning](https://semver.org). Beacon is pre-1.0
(`bump-minor-pre-major`), so a breaking change bumps the minor and `feat`/`fix`
bump the patch. To force a specific version, put `Release-As: X.Y.Z` in a
commit message on `main`.

## Cutting a release

1. Merge feature/fix PRs to `main`.
2. `release-please` opens and updates a Release PR titled
   `chore(main): release X.Y.Z` that accumulates every unreleased change.
3. Review it. The diff is just `CHANGELOG.md`, `package.json` and
   `.release-please-manifest.json`; reword changelog entries in the PR if you
   like.
4. Merge it. That tags `vX.Y.Z`, publishes the GitHub Release and starts the
   publish jobs.

The Release PR itself gets no CI runs: PRs opened by the built-in
`GITHUB_TOKEN` don't trigger workflows. Its source PRs were already green.

## What gets published

### Container images

`web`, `admin-rpc` and `cli` are built for `linux/amd64` and `linux/arm64` on
native runners (Next.js under QEMU is far too slow), then merged into one
multi-platform tag per image, tagged with the exact version and `latest`:

- `ghcr.io/thoughts-on-things/beacon/web`
- `ghcr.io/thoughts-on-things/beacon/admin-rpc`
- `ghcr.io/thoughts-on-things/beacon/cli`

After web and admin-rpc publish, the all-in-one job layers those exact tags
onto the Java 25 server image and publishes
`ghcr.io/thoughts-on-things/beacon/server` for both architectures. This
image is available through GHCR only.

The image path is fixed by `IMAGE_NAMESPACE` in the workflow rather than
derived from the repository name: every installed beacon pulls
`thoughts-on-things/beacon/*`, so it never moves with the source.

With `REGISTRY_MIRROR_ENABLED`, `mirror-images` copies each published index to
Beacon's own registry (`registry.beacon-mc.io` by default) with `oras cp`,
after `registry-preflight` confirms the push credential works. Clients pull
from that registry by default and fall back to GHCR with
`BEACON_IMAGE_REGISTRY=ghcr.io`.

### CLI

`publish-cli` stamps `packages/cli/package.json` with the release version,
packs the tarball and attaches these to the GitHub Release:

| Asset | Purpose |
| ----- | ------- |
| `beacon-cli.tgz` / `.sha256` | Stable name and its SHA-256 (bare hex) |
| `beacon-cli-X.Y.Z.tgz` / `.sha256` | Versioned copy for manual pinning |
| `install.sh`, `install.ps1`, `bootstrap.sh` | Installer scripts (archival; the canonical copies are served at `beacon-mc.io/install.sh` and `/install.ps1`) |

The versioned tarball and checksum are also uploaded to
`https://downloads.thoughtsonthings.io/beacon/cli/<version>/`. The primary
install path is the `cli` image:

```sh
curl -fsSL https://beacon-mc.io/install.sh | sh
```

```powershell
irm https://beacon-mc.io/install.ps1 | iex
```

The installers pull `registry.beacon-mc.io/thoughts-on-things/beacon/cli:<version>`
and extract the prebuilt app onto the host. Beacon Atlas serves the installers
with the current version injected, and the release feed at `/api/releases`,
both read from this repository's `CHANGELOG.md`.

### Desktop launcher

| Job | Output | Gate |
| --- | ------ | ---- |
| `build-launcher` | macOS `.dmg` (signed + notarized), Windows NSIS `-setup.exe` (Azure-signed once configured), Linux `.AppImage` + `.deb`, updater artifacts + signatures | `LAUNCHER_RELEASE_ENABLED` |
| `publish-launcher` | the above as the `ghcr.io/thoughts-on-things/beacon/launcher` OCI artifact, which Beacon Atlas serves for downloads and self-update | `LAUNCHER_RELEASE_ENABLED` |
| `build-launcher-msix` | Microsoft Store MSIX, attached to the Release for Partner Center | `LAUNCHER_MSSTORE_ENABLED` |

`publish-launcher` also uploads the bundles to the downloads site under
`beacon/launcher/<version>/` (`DOWNLOADS_R2_ENABLED`), and optionally to the
Atlas's object store under `launcher/<version>/` (`LAUNCHER_R2_ENABLED`).
Windows store details: [LAUNCHER_WINDOWS_STORE.md](LAUNCHER_WINDOWS_STORE.md).
Signing setup: [`apps/launcher/README.md`](../apps/launcher/README.md).

The repository has immutable releases on, so nothing can be attached to a
GitHub Release once it is published. release-please therefore opens each
release as a draft (with its tag, `force-tag-creation`), every job uploads to
the draft, and `publish-release` publishes it once none of them failed. If a
job fails, the release stays a draft: fix the cause and re-run the failed jobs.

To republish one release's launcher (a failed or skipped launcher build), run
the Release workflow manually with `launcher_tag` set, e.g.
`gh workflow run release.yml -f launcher_tag=v0.85.0`. Only the launcher jobs
run; they build that tag and upload to its existing GitHub Release, so this
works only for a release that is still a draft or was published before
immutable releases were turned on (v0.85.2 and earlier).

### npm packages

`publish-packages` publishes four packages to npm under the release version,
with [provenance](https://docs.npmjs.com/generating-provenance-statements):

| Package | Source | What it is |
| ------- | ------ | ---------- |
| `@thoughts-on-things/beacon-protocol` | [`packages/beacon-protocol`](../packages/beacon-protocol) | The beacon ↔ Atlas wire contract |
| `@thoughts-on-things/beacon-minecraft` | [`packages/minecraft`](../packages/minecraft) | Minecraft identity and auth helpers |
| `@thoughts-on-things/beacon-ui` | [`packages/ui`](../packages/ui) | The design system, compiled to JavaScript |
| `@thoughts-on-things/beacon-site` | [`packages/site`](../packages/site) | Operator docs, `CHANGELOG.md` and the installer scripts |

Inside this repository they are ordinary workspace packages: apps import the
source directly and nothing needs publishing to develop. `pnpm pack` swaps in
the published shape (`workspace:*` ranges become the release version, and
`ui` exports `dist/` instead of `src/`). The other packages (`shared`,
`launch`, `cli`) stay private.

### Beacon Atlas

Beacon Atlas is built from its own repository against pinned versions of the
npm packages above, including the docs, changelog and installers from
`beacon-site`. Once the images are published (and mirrored, when the mirror is
on) and the packages are on npm, `notify-atlas` sends a `beacon-release`
`repository_dispatch` event, and Atlas bumps its pins and redeploys.

## Repository setup

The workflow is inert until `RELEASES_ENABLED` is `true`, and every target
below has its own gate, so each can be turned on independently.

**Settings**

- Merge method: squash only, with the squash commit title set to the PR title.
- Settings → Actions → General: allow GitHub Actions to create and approve
  pull requests (release-please opens the Release PR).
- The GHCR packages `thoughts-on-things/beacon/{web,admin-rpc,cli,launcher}`
  predate this repository. On each package's settings page, under
  **Manage Actions access**, add this repository with the **Write** role, or
  the publish jobs get `403` from GHCR.
- On npmjs.com, add a **trusted publisher** to each of the four packages
  (GitHub Actions, repository `thoughts-on-things/beacon-mc`, workflow
  `release.yml`). No npm token is stored in the repository.

**Variables**

| Variable | Used by |
| -------- | ------- |
| `RELEASES_ENABLED` | Turns the whole workflow on |
| `REGISTRY_MIRROR_ENABLED`, `BEACON_REGISTRY_HOST` (optional) | `registry-preflight`, `mirror-images` |
| `DOWNLOADS_R2_ENABLED`, `CLOUDFLARE_ACCOUNT_ID`, `DOWNLOADS_R2_BUCKET` (optional, default `downloads`) | CLI and launcher uploads to the downloads site |
| `LAUNCHER_RELEASE_ENABLED`, `LAUNCHER_MICROSOFT_CLIENT_ID` | Launcher build and publish |
| `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE` | Windows code signing (activates when set) |
| `LAUNCHER_R2_ENABLED`, `ATLAS_R2_ENDPOINT`, `ATLAS_R2_BUCKET` | Optional launcher upload to the Atlas object store |
| `LAUNCHER_MSSTORE_ENABLED`, `LAUNCHER_MSIX_IDENTITY_NAME`, `LAUNCHER_MSIX_PUBLISHER`, `LAUNCHER_MSIX_PUBLISHER_DISPLAY_NAME` | Microsoft Store MSIX |
| `NPM_PUBLISH_ENABLED` | `publish-packages` |
| `ATLAS_DISPATCH_ENABLED`, `ATLAS_DISPATCH_REPO` | `notify-atlas` (also needs `NPM_PUBLISH_ENABLED`) |

**Secrets**

| Secret | Used by |
| ------ | ------- |
| `BEACON_REGISTRY_USERNAME`, `BEACON_REGISTRY_PASSWORD` | Push credential for the Beacon registry |
| `CLOUDFLARE_DOWNLOADS_API_TOKEN` | R2 object write on the downloads bucket |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Launcher updater signatures |
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `KEYCHAIN_PASSWORD`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | macOS signing and notarization |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | Windows code signing |
| `ATLAS_R2_ACCESS_KEY_ID`, `ATLAS_R2_SECRET_ACCESS_KEY` | Optional launcher upload to the Atlas object store |
| `ATLAS_DISPATCH_TOKEN` | Token allowed to send `repository_dispatch` to `ATLAS_DISPATCH_REPO` |

## Deploying

Hosts consume releases through the Beacon CLI, which runs the prebuilt images
instead of building from source. Runbook (host setup, updating, rollback,
troubleshooting): [DEPLOY.md](DEPLOY.md).
