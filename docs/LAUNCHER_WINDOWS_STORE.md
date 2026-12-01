# Shipping the launcher on Windows

Two Windows distribution paths, both first-class:

| Path | Artifact | Signing | Self-update | Default? |
| ---- | -------- | ------- | ----------- | -------- |
| **Microsoft Store** | MSIX (`winapp` CLI) | Store re-signs on submission | Store-managed (in-app updater disabled) | **Yes** — the Windows download CTAs lead with the Store |
| **Direct download** | NSIS `-setup.exe` | Azure Artifact Signing (Authenticode) | Tauri updater via the Atlas feed | Secondary ("Or download the .exe") |

The two share one codebase and one release. The **same** `tauri.conf.json` version
is stamped into both; the only behavioural difference is that the Store build
detects MSIX package identity at runtime and turns its in-app updater off (see
[Self-update](#self-update-who-updates-the-app)).

This doc is the runbook for both. For the rest of the release pipeline see
[RELEASING.md](RELEASING.md); for the launcher itself see
[`apps/launcher/README.md`](../apps/launcher/README.md).

---

## TL;DR — what you have to do once

Everything in CI is wired and **inert until you set repo variables**, mirroring
the macOS-signing / Fly-deploy pattern. To go live on the Store:

1. **Partner Center → reserve the app name** "Beacon Launcher" and open
   **Product management → Product identity**. Copy the three identity values.
2. **Set repo variables** (Settings → Secrets and variables → Actions → Variables):
   - `LAUNCHER_MSSTORE_ENABLED = true`
   - `LAUNCHER_MSIX_IDENTITY_NAME` = Partner Center `Package/Identity/Name`
   - `LAUNCHER_MSIX_PUBLISHER` = Partner Center `Package/Identity/Publisher` (the `CN=…` string)
   - `LAUNCHER_MSIX_PUBLISHER_DISPLAY_NAME` = Partner Center `Package/Properties/PublisherDisplayName`
3. **(Optional, recommended) dry-run** the packaging now: Actions → **Launcher
   MSIX** → Run workflow. Download the `.msix` artifact and confirm it installs.
4. **Cut a release** as usual. CI attaches `*.msix` to the GitHub Release.
5. **First submission:** download that `.msix`, upload it in Partner Center,
   complete the listing (description, screenshots, age rating, privacy policy),
   and submit for certification.
6. **Flip the website to Store-first:** set `ATLAS_LAUNCHER_MS_STORE_URL` on the
   Atlas (Fly) to your listing URL, e.g.
   `https://apps.microsoft.com/detail/<product-id>`. The Windows download cards
   immediately lead with the Store; the `.exe` stays as the secondary link.

Steps 1, 5 and the listing content can only be done by you in Partner Center.
Everything else is automated or a one-line setting.

---

## The Store (MSIX) path

### How CI builds it

Tauri has no MSIX target, so we use Microsoft's **`winapp` CLI** (the path from
[Microsoft's Tauri guide](https://learn.microsoft.com/en-us/windows/apps/dev-tools/winapp-cli/guides/tauri)).
All launcher CI runs on **Blacksmith** runners (no GitHub-hosted runners
anywhere in this repo) — the Windows jobs use `blacksmith-2vcpu-windows-2025`
(Windows Server 2025, currently Blacksmith public beta), macOS uses
`blacksmith-6vcpu-macos-latest`, and the Linux AppImage stays on
`blacksmith-2vcpu-ubuntu-2204` for glibc 2.35. The `build-launcher-msix` job in
[`release.yml`](../.github/workflows/release.yml):

1. Builds the release exe only: `tauri build --no-bundle --target x86_64-pc-windows-msvc`.
2. Stamps [`Package.appxmanifest`](../apps/launcher/src-tauri/Package.appxmanifest)
   with the identity (from the repo variables) and the version.
3. Stages the single exe and runs `winapp pack ./dist` (no `--cert`).
4. Uploads the resulting `*.msix` to the GitHub Release.

It's gated on `release_created == true && vars.LAUNCHER_MSSTORE_ENABLED == 'true'`,
and fails fast with a clear message if the toggle is on but the identity
variables are missing.

A second workflow, [`launcher-msix.yml`](../.github/workflows/launcher-msix.yml),
runs the same packaging on **workflow_dispatch** (a dry-run that uploads the
`.msix` as a build artifact, using placeholder identity if the vars aren't set)
and on **pull requests that touch the manifest or Assets** (so a broken package
manifest is caught before a release).

### No signing — the Store re-signs

We deliberately **do not** sign the MSIX. The Microsoft Store re-signs every
MSIX/AppX with its own certificate on submission, so a CA cert isn't needed for
the Store build. (Authenticode signing via Azure is still used for the **direct
`.exe`** — see below.)

### Package identity

The three identity values live in Partner Center at **Product management →
Product identity** and map to the manifest like so (they are
**case- and whitespace-sensitive**):

| Partner Center field | Manifest | Repo variable |
| -------------------- | -------- | ------------- |
| `Package/Identity/Name` | `<Identity Name>` | `LAUNCHER_MSIX_IDENTITY_NAME` |
| `Package/Identity/Publisher` | `<Identity Publisher>` (`CN=…`) | `LAUNCHER_MSIX_PUBLISHER` |
| `Package/Properties/PublisherDisplayName` | `<PublisherDisplayName>` | `LAUNCHER_MSIX_PUBLISHER_DISPLAY_NAME` |

They're not secret (they're visible in any installed package), but they're kept
as repo variables so the committed manifest carries `__PLACEHOLDER__` tokens and
CI stamps the real values — no identity churn in the diff.

### Version scheme (important)

The Store requires a **4-part** version where the **first digit is ≥ 1** (a `0`
major is rejected) and the **last digit is `0`** (Store-reserved). The launcher
is pre-1.0 (`0.55.x`), so the app version can't be used verbatim. CI maps:

```
app X.Y.Z  ->  MSIX (X+1).Y.Z.0
```

So `0.55.0` ships as Store version **`1.55.0.0`**, and a future `1.0.0` becomes
`2.0.0.0` — always increasing across the 0.x → 1.x boundary, which the Store
requires. The GitHub Release tag and the in-app version stay the real semver
(`v0.55.0`); only the Store's version number carries the `+1` major. If you'd
prefer a different scheme, change the one `MSIX_VERSION` line in both workflows.

### WebView2

The MSIX relies on the **Evergreen WebView2 runtime** (preinstalled on Windows 11
and on Windows 10 with current Edge); it is **not** bundled. The manifest targets
Windows 10 2004 (`10.0.19041.0`) and up. If you ever need to guarantee WebView2
on a bare Windows 10 image, the follow-up is to bundle the fixed-version runtime
(~150 MB) — not needed for the common case.

### WACK will not pass — and that's expected

The Windows App Certification Kit's S-Mode "blocked executables" test flags
`CreateProcessW` / `ShellExecuteW`, which come from **WebView2 itself** (a
Microsoft library). This is a known, unfixed limitation for every WebView2/Electron
app ([tauri#14935](https://github.com/tauri-apps/tauri/issues/14935)). It does
**not** block Store certification. CI therefore does **not** run WACK as a gate;
don't add one expecting green.

---

## The direct `.exe` path (Azure Artifact Signing)

The `build-launcher` job builds the NSIS `-setup.exe` and signs it with **Azure
Artifact Signing** the moment the credentials exist. It's wired and inert; to
activate it set:

- Repo **variables**: `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`,
  `AZURE_SIGNING_PROFILE`
- Repo **secrets**: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`
  (the signing service principal)

When `AZURE_SIGNING_ACCOUNT` is set, the "Enable Windows code signing" step
stamps a `signCommand` into `tauri.windows.conf.json` and `artifact-signing-cli`
signs each artifact. The signed `.exe` flows through the existing GHCR + Atlas
download + self-update pipeline unchanged. This is the **secondary** Windows
download once the Store is live.

---

## Self-update: who updates the app?

| Install | Updater |
| ------- | ------- |
| Store (MSIX) | **Microsoft Store.** The in-app updater is off. |
| Direct `.exe` | **Tauri updater** against `beacon-mc.io/download/launcher/latest.json`. |

The launcher detects MSIX package identity at runtime (`Package::Current()` —
[`lib.rs`](../apps/launcher/src-tauri/src/lib.rs) `running_with_package_identity`)
and makes the `updater_supported` command return `false` for packaged builds. The
in-app update banner and the Settings "Check for updates" control then hide
themselves (Settings shows "Updates are managed by the installed app"). A
packaged app can't replace its own binary, so self-update there would only fail;
the Store delivers updates instead when you publish a new submission.

---

## The website "default to Store" knob

`ATLAS_LAUNCHER_MS_STORE_URL` (read by the Atlas at runtime — set it as a Fly
secret/env, no rebuild needed) makes the Windows download surfaces lead with the
Store:

- **Unset** (default): Windows cards/CTAs link to the signed `.exe`
  (`/download/launcher?platform=windows`).
- **Set** to the listing URL: the hero CTA and the Windows card lead with
  **"Get from Microsoft Store"**, and the `.exe` becomes the secondary
  "Or download the .exe" link.

There's one canonical listing (the launcher is Beacon's, served identically to
every Atlas), so this single value flips the default everywhere. Set it only
**after** the listing is live and certified.

---

## Optional: auto-submit from CI (future)

The first submission is manual (listing content, age rating, etc.). **Updates**
can be automated later with Microsoft's `msstore` CLI
([`microsoft/microsoft-store-apppublisher`](https://github.com/microsoft/msstore-cli)),
which is currently preview and **free-products-only**. It needs a Microsoft Entra
(Azure AD) app with the **Manager** role in Partner Center. Sketch:

```yaml
- uses: microsoft/microsoft-store-apppublisher@v1.1
- run: msstore reconfigure --tenantId ${{ secrets.MSSTORE_TENANT_ID }}
        --sellerId ${{ secrets.MSSTORE_SELLER_ID }}
        --clientId ${{ secrets.MSSTORE_CLIENT_ID }}
        --clientSecret ${{ secrets.MSSTORE_CLIENT_SECRET }}
- run: msstore publish path/to/Beacon.msix -id <Store product Id>
```

Not wired today on purpose (preview tooling + needs the Entra app). Ask to add it
once the first submission is through and the Entra app exists.

---

## First-submission watch list

Things that can only be verified against a real Store install (mirrors the
README's macOS list):

- **`beacon://` deep links** reach the Store-installed app. MSIX registers the
  scheme via the manifest `windows.protocol` extension (not the NSIS-time
  registration), so click "Play in Beacon" from a server page and confirm the
  installed app focuses + launches.
- **WebView2 present** on the test machine (Win11, or Win10 with Edge). A bare
  VM without WebView2 will fail to render.
- **In-app updater hidden:** Settings → Updates shows "managed by the installed
  app", no "Check for updates" button.
- **Single instance / argv forwarding** for protocol activation works for the
  packaged app.

## Troubleshooting

- **`winapp pack` fails "multiple/zero exe"** — the staging step must leave
  exactly one `.exe` in `dist/`. The job copies the single top-level
  `target/<triple>/release/*.exe`; a stray exe there breaks `$targetnametoken$`
  resolution.
- **Upload rejected, version** — check the 4-part rule (first ≥ 1, last = 0).
- **Upload rejected, identity mismatch** — `Name`/`Publisher` must match Product
  identity exactly (case + whitespace). Re-copy from Partner Center.
- **`setup-WinAppCli` only has `@v0.1`** — that's the only release tag; pin to a
  commit SHA if you want stronger reproducibility (the CLI is public preview).
