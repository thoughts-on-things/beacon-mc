# @beacon/launcher

**Beacon Launcher** — a signed, cross-platform desktop app that takes a player
from "click Play on a server page" to in-game: the right Minecraft client,
mod loader, mods, Java, and Microsoft auth, ideally one click.

It does a **real install + launch** from a `beacon://play` deep link: sign in
with Microsoft → resolve the loadout manifest → download + verify the
client/loader/mods/assets → provision Java → spawn the JVM signed in, with live
progress. Today that covers **Fabric/Quilt/Forge/NeoForge**: Fabric/Quilt
resolve from loader metadata, while Forge/NeoForge run their official installer
processors inside the launcher's per-server instance before booting the
generated launcher profile. The launch engine itself is the shared
`@beacon/launch` package (`docs/LAUNCH_ENGINE.md`).

## Stack

- **[Tauri v2](https://tauri.app)** native shell (Rust) — `src-tauri/`. Owns the
  window, the `beacon://` deep-link scheme, and the launch engine's native ports
  (`src/{instance,java,launch}.rs`: download/verify/extract, Java provisioning,
  JVM spawn) plus Microsoft sign-in (`src/auth.rs`: the public-client device-code
  flow + the refresh token in the OS keychain). Everything it installs is
  hermetic under one app-data folder (`runtimes/`, `instances/`, `settings.json`)
  — Settings → Data → Remove all data wipes it; the refresh token lives in the OS
  keychain (cleared by Sign out).
- **[Vite](https://vite.dev) + React 19 + Tailwind v4** frontend — `src/`. A
  static SPA (not Next.js) so it drops cleanly into the Tauri webview.
- Reuses **`@thoughts-on-things/beacon-ui`** directly: the canvas `LiveEarth` globe and the
  `BeaconMark`, plus the shared design tokens (`@thoughts-on-things/beacon-ui/theme.css`).
- Loadout/location mock data is shaped to the real `@thoughts-on-things/beacon-protocol` types, so
  the contracts already line up with production.

## Native idiom (intentional divergence)

The web surfaces follow Beacon's "block & pixel" design system (see
`AGENTS.md`). The launcher deliberately does **not**: it follows the host OS's
native idiom (macOS Liquid Glass first; Windows Fluent / GNOME libadwaita
later), and Beacon shows through only as the **grass-green accent + logo + the
live-earth globe**. The per-OS tokens live in `src/styles/launcher.css`
(`.os-mac` is wired today; `.os-win` / `.os-gnome` tokens are present but not
yet selected). Glass/vibrancy, rounded native chrome, and the system font are
expected here — they are not violations of the web rules.

## Scripts

| Script                       | What it does                                              |
| ---------------------------- | --------------------------------------------------------- |
| `pnpm dev`                   | Vite dev server (frontend only, in a browser)             |
| `pnpm build`                 | Build the frontend (`dist/`) — **no Rust** (keeps `pnpm -r build` green) |
| `pnpm typecheck` / `lint` / `test` | Standard monorepo checks                            |
| `pnpm tauri:dev`             | Run the native window (compiles the Rust shell)           |
| `pnpm tauri:build`           | Build + bundle the app                                    |

The native build needs the Rust toolchain (and, on first run, downloads a large
crate tree); it is intentionally kept out of the default `build` so CI and
contributors without `cargo` stay green.

### From the repo root

```bash
just launcher          # native dev window (HMR) — for UI iteration
just launcher-app      # build + install the bundle so beacon:// registers,
                       # then the web "Play in Beacon" button hands off to it
just launcher-web      # frontend only, in a browser (no Rust)
```

**macOS deep-link gotcha:** a `tauri dev` binary can **never** receive `beacon://`
links — the scheme is only registered from an installed `.app` bundle. So use
`just launcher` for UI work, and `just launcher-app` to test the real
click-Play flow end-to-end (re-run it after launcher changes; the bundle ships
its own built frontend). `just dev` seeds a shared Fabric loadout, so its home
page has a working **Play in Beacon** button.

No Rust yet? Install via [rustup](https://rustup.rs); the Tauri CLI checks the
rest of the platform prerequisites and points you at anything missing.

## Configuration

Microsoft sign-in uses the **same Azure app as the Atlas broker** (the client id
behind `ATLAS_MICROSOFT_CLIENT_ID`) — **not** a separate registration. That app
is already approved with Mojang for the Minecraft Services API, so the launcher
avoids the `api.minecraftservices.com` 403 + ~24h review a fresh app would hit.
Set its client id at build time via `VITE_MICROSOFT_CLIENT_ID` (copy
`.env.example` → `.env.local`; in CI releases it comes from the
`LAUNCHER_MICROSOFT_CLIENT_ID` repo variable — see Releasing). The launcher is a
public client: **no client secret** (it would leak in the distributed binary)
and **no redirect URI** for the device-code flow. The one setup step on that app
is enabling **"Allow public client flows" = Yes** (Authentication → Advanced) so
the device-code grant works; `XboxLive.signin` is requested as a scope at sign-in
(dynamic consent — nothing to add under API permissions). Unset =
the sign-in screen shows a "not configured" state instead of hanging.

The Atlas directory origin defaults to `https://beacon-mc.io` so packaged
builds browse the public directory even if no env is injected. The root
`just launcher*` recipes override `VITE_ATLAS_URL=http://localhost:3100` for
local Atlas work.

Sign-in uses the **device-code flow**: the launcher shows a short code + a
verification URL, the user authorizes in their own browser (no embedded
webview), and the refresh token is stored in the OS keychain — Beacon/Atlas
never see Microsoft/Xbox/Minecraft tokens (the same invariant as the
[Atlas auth broker](../../docs/AUTH_FLOW.md); the broker identifies the *web*
session, the launcher mints the *game* session client-side).

## Remaining (follow-ups, per #178)

- End-to-end Forge/NeoForge bake time on release hardware. First launch runs
  official binary-patching processors, so keep an eye on progress copy and log
  surfacing for very large packs.
- Windows arm64 (the NSIS `.exe` and the Store MSIX build x64 only today; the
  MSIX path can add arm64 as a second `winapp pack` input folder).
- Linux/GNOME native idioms + release packaging.

## Releasing

macOS and Windows desktop bundles build in `.github/workflows/release.yml` (the
`build-launcher` job via `tauri-action`) when a release-please release is cut.
It is **off by default** — turn it on and add signing/config once ready:

1. **Enable it:** set the repo **variable** `LAUNCHER_RELEASE_ENABLED=true`
   (Settings → Secrets and variables → Actions → Variables).
2. **Microsoft sign-in:** set the repo **variable** `LAUNCHER_MICROSOFT_CLIENT_ID`
   to the public-client Azure app id (it's a client id, not a secret, so a
   variable — not a secret — is correct). The job passes it to the build as
   `VITE_MICROSOFT_CLIENT_ID`. The job also explicitly bakes
   `VITE_ATLAS_URL=https://beacon-mc.io` for the public directory. Leave the
   client id unset and the released app ships with sign-in disabled (the "not
   configured" state), so set it before shipping.
3. **macOS signing + notarization** — add these repo **secrets** (a "Developer
   ID Application" cert exported to `.p12`, then `openssl base64 -A -in cert.p12`):
   - `APPLE_CERTIFICATE` (base64 `.p12`), `APPLE_CERTIFICATE_PASSWORD`
   - `APPLE_SIGNING_IDENTITY` (`security find-identity -v -p codesigning`)
   - `APPLE_ID`, `APPLE_PASSWORD` (app-specific password), `APPLE_TEAM_ID`
   - `KEYCHAIN_PASSWORD` (any value; the CI build keychain)

   They're already wired into the job — once present, builds sign + notarize
   automatically. (API-key notarization is an alternative — see the workflow.)
4. **Windows** ships two ways — see
   [`docs/LAUNCHER_WINDOWS_STORE.md`](../../docs/LAUNCHER_WINDOWS_STORE.md) for
   the full runbook:
   - **Direct `.exe`** — the workflow builds the x64 NSIS installer
     (`Beacon.Launcher_<version>_x64-setup.exe`) and signs it with **Azure
     Artifact Signing** once provisioned. Add repo variables
     `AZURE_SIGNING_ENDPOINT` / `AZURE_SIGNING_ACCOUNT` / `AZURE_SIGNING_PROFILE`
     and secrets `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET`;
     the signing step then activates itself. Until then the `.exe` is unsigned
     and Windows shows the unknown-publisher warning.
   - **Microsoft Store (MSIX)** — the `build-launcher-msix` job packages the app
     with Microsoft's `winapp` CLI and attaches the `.msix` to the release for
     Partner Center. Enable with `LAUNCHER_MSSTORE_ENABLED=true` plus the
     `LAUNCHER_MSIX_*` identity variables from Partner Center. The Store re-signs
     on submission (no cert needed), and the Store build's in-app self-update is
     disabled — the Store manages updates.
5. **Self-update signing** — the updater verifies each downloaded bundle against
   a minisign key. The **public** half is committed (`tauri.conf.json` →
   `plugins.updater.pubkey`); add **only** the private half as a repo **secret**:

   ```sh
   gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.beacon-launcher-keys/updater.key
   ```

   > [!IMPORTANT]
   > The key was generated **without a password**. Leave
   > `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` **unset** (it resolves to empty, which
   > matches the key). Setting it to any non-empty value makes `tauri signer
   > sign` fail → the macOS `build-launcher` job goes red → **no dmg on the
   > release** (the download breaks). The secret must exist **before** the next
   > release tag; a release cut without it publishes unsigned updater artifacts
   > and self-update stays silent until the release after.

   To rotate the key: `pnpm --filter @beacon/launcher tauri signer generate -w
   <path>`, replace the `pubkey` in `tauri.conf.json`, and re-set the secret.
   (Rotating invalidates updates for clients pinned to the old pubkey, so they
   re-download from `/download` once.)
6. **Linux** release bundles are deferred until GNOME/libadwaita idioms and
   distribution paths are supported.

## Auto-updates

The launcher self-updates over an **Atlas-proxied GHCR** channel — the same
public, no-auth path the download uses, because the repo is private (GitHub
release assets 404 for logged-out players).

> [!NOTE]
> This covers the **direct downloads** (macOS `.dmg`, Windows `.exe`, Linux
> `.AppImage`). A **Microsoft Store** install (MSIX) updates through the Store
> instead: the launcher detects MSIX package identity at runtime and disables its
> in-app updater. See
> [`docs/LAUNCHER_WINDOWS_STORE.md`](../../docs/LAUNCHER_WINDOWS_STORE.md).

- `build-launcher` builds the macOS **`app`** target alongside `dmg` (the
  `.app.tar.gz` updater artifact only comes from `app`; `dmg` alone emits none)
  and, with the signing secret present, signs the `.app.tar.gz` / `-setup.exe`
  and emits each `.sig`.
- `publish-launcher` pushes those updater artifacts (+ sigs) to the public GHCR
  OCI artifact next to the download bundles (matched by suffix, so the exact
  bundler filename doesn't matter).
- Atlas serves the feed: `GET /download/launcher/latest.json` builds Tauri's
  update manifest (both `darwin-*` arch keys → the one universal tarball,
  `windows-x86_64` → the exe), inlines each `.sig` from GHCR, and points the
  download `url` at `GET /download/launcher/update/<platform>`, which streams the
  updater artifact. The launcher's updater (`tauri.conf.json` →
  `plugins.updater.endpoints`) checks this on boot.
- It's **fail-safe**: a missing signature or unavailable artifact makes the feed
  offer *no* update rather than break — so an unsigned/old release simply doesn't
  self-update.

**First signed release — watch list** (these can't be verified before a real
release tag):

- The universal `app` target actually emitting `Beacon Launcher.app.tar.gz` +
  `.sig` (verified single-arch locally) — eyeball the mac `build-launcher` log
  for the `(updater)` artifact line.
- macOS **notarization of the updated `.app`** (notarization staples to the dmg,
  not necessarily the `.app.tar.gz`) — watch the first real self-update
  (0.38→0.39) for a Gatekeeper block on relaunch.
- **End-to-end signal:** install the current release, then when the next version
  ships *and Atlas redeploys*, the in-app update banner should appear within a
  boot.

Bundles attach to the GitHub Release for that version tag and are republished
to the public launcher GHCR artifact so Atlas can serve them to logged-out
players.
