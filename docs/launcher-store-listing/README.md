# Beacon Launcher Microsoft Store listing kit

This is the Partner Center copy/paste kit for the first Microsoft Store submission of **Beacon Launcher**. It intentionally does **not** include generated or mock screenshots: Store screenshots should be captured from the Windows MSIX that is being submitted so the listing accurately represents the certified build.

## Store listing — English (United States)

| Partner Center field         | Value                                                                                                                                                       |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product name                 | Beacon Launcher                                                                                                                                             |
| Short title                  | Beacon                                                                                                                                                      |
| Voice title                  | Beacon Launcher                                                                                                                                             |
| Developed by                 | ThoughtsOnThings LLC                                                                                                                                        |
| Copyright and trademark info | © 2026 ThoughtsOnThings LLC. Minecraft is a trademark of Mojang Studios. Beacon Launcher is not affiliated with or endorsed by Mojang Studios or Microsoft. |
| Additional license terms     | Leave blank unless product/legal needs terms beyond the Standard Application License Terms.                                                                 |
| What's new in this version   | First Microsoft Store submission of Beacon Launcher for Windows.                                                                                            |

### Description

Beacon Launcher is the fastest way to join a Beacon-powered Minecraft server from Windows. Sign in once, open a server invite, and the launcher installs the right Minecraft version, loader, and client mods before starting the game.

Use the Library to return to servers you have already joined, Browse to discover public Beacon listings from the Atlas, and Downloads to review the packs installed on your PC. Beacon keeps server launch details in one native desktop app, supports `beacon://` play links from server pages, and lets Microsoft Store installs update through the Store.

Beacon is built for small Minecraft communities that want a simple, safe play button instead of a long setup guide. It does not include Minecraft; you still need a valid Minecraft account and access to each server you join.

### Short description

A native Windows launcher for Beacon-powered Minecraft servers. Sign in, open a server invite, and Beacon installs the right version, loader, and client mods before starting Minecraft.

### Product features

- One-click play from Beacon server pages and `beacon://` links.
- Installs the required Minecraft version, loader, and client mods for each server.
- Library view keeps recently played Beacon servers ready to relaunch.
- Browse public Beacon listings from the Atlas directory.
- Review installed server packs and optional mods from the Downloads area.
- Native Windows desktop shell with Microsoft Store managed updates.
- Keeps Microsoft sign-in brokered through Beacon Atlas; individual servers do not receive Microsoft credentials.

### Keywords

Use all seven keyword slots:

1. Minecraft launcher
2. Beacon
3. modded Minecraft
4. server launcher
5. Minecraft mods
6. Atlas directory
7. multiplayer

## Required and recommended images

### Screenshots — required

Partner Center requires at least one PC screenshot. Capture these from the Store MSIX on Windows after installing the exact package being submitted:

1. **Library** — the main “Your servers” view with at least one installed Beacon server.
2. **Browse** — the Atlas directory/globe view.
3. **Downloads** — installed server packs and optional mods.
4. **Settings** — account, install, updates, and local data controls.

Use PNG format, landscape orientation, and at least 1366 × 768 pixels. The Store allows up to 30 screenshots and recommends at least four per supported device family.

### Store logos and display images

The package already carries these square logo assets in the Tauri Windows asset folder:

| Store field        | Asset size | Existing source asset                                  |
| ------------------ | ---------: | ------------------------------------------------------ |
| Store package logo |    50 × 50 | `apps/launcher/src-tauri/Assets/StoreLogo.png`         |
| 1:1 display icon   |  150 × 150 | `apps/launcher/src-tauri/Assets/Square150x150Logo.png` |
| 1:1 display icon   |    71 × 71 | `apps/launcher/src-tauri/Assets/Square71x71Logo.png`   |

Partner Center can use the package logos by default. The optional 300 × 300 Store app tile icon is not currently checked in as a separate listing asset; export it from the Beacon source icon only if marketing wants a Store-specific tile that differs from the package imagery.

### Optional marketing art

These are recommended by Partner Center but should be produced as reviewed marketing assets, not generated placeholders:

| Store field         |                       Size |
| ------------------- | -------------------------: |
| 9:16 Poster art     |  720 × 1080 or 1440 × 2160 |
| 1:1 Box art         | 1080 × 1080 or 2160 × 2160 |
| 16:9 Super hero art | 1920 × 1080 or 3840 × 2160 |

If a trailer is added, include caption and audio-description files, and provide 16:9 Super hero art with no product title. Leave trailers blank for the first submission unless those accessibility assets are also ready.

## First-submission checklist

- Reserve the **Beacon Launcher** product name in Partner Center.
- Copy the package identity values into the repository variables described in `docs/LAUNCHER_WINDOWS_STORE.md`.
- Build or download the release MSIX artifact.
- Install that MSIX on Windows and capture the required screenshots from the installed app.
- Paste the copy from this file into the English (United States) Store listing.
- Complete age rating, privacy policy, pricing/availability, and certification notes in Partner Center.
- Submit for certification.
