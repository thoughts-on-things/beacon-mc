---
name: mc-icons
description: Download Minecraft item, block, and mob icons from the McIcons / ccvaults catalog and vendor them into a repository as static PNG assets. Use when the user wants Minecraft icons or game-concept artwork, wants to self-host Minecraft UI icons instead of hotlinking a CDN, or mentions ccvaults, McIcons, or sourcing Minecraft icon art.
---

# mc-icons

Fetches Minecraft icon artwork from the **McIcons** catalog (by ccLeaf,
served at `ccvaults.com`) and saves it into a target directory, so a repo
self-hosts the PNGs with no runtime dependency on the McIcons CDN.

The helper script is `scripts/fetch_icons.py` (Python 3 stdlib, no deps).
Run it from the repo root — paths below assume this skill lives at
`.claude/skills/mc-icons/`.

## Quick start

Download icons into a repo's static assets directory:

```sh
python3 .claude/skills/mc-icons/scripts/fetch_icons.py download \
  --dest apps/web/public/mc-icons --max-size 128 \
  Clock Compass Diamond_Sword Diamond_Pickaxe
```

Each icon is saved as a kebab-case `.png` (`clock.png`, `diamond-sword.png`)
and a `manifest.json` in the dest directory records every source path.
Catalog assets ship at **1024×1024** — pass `--max-size` to downscale them
to a sane UI size on the way in.

## Workflow

1. **Find the icon.** Icon names come from the catalog — search first if
   unsure of the exact name:
   ```sh
   python3 .claude/skills/mc-icons/scripts/fetch_icons.py search sword --set items
   python3 .claude/skills/mc-icons/scripts/fetch_icons.py sets   # list catalog sets
   ```
2. **Download** with `download --dest <dir> <spec>...`. A spec is:
   - `NAME` — resolve across all sets (e.g. `Clock`)
   - `NAME=out` — rename the saved file (e.g. `Diamond_Sword=sword`)
   - `set:NAME` — restrict to one catalog set (e.g. `items:Clock`)
   - combined: `items:Diamond_Sword=sword`

   Flags: `--quality hd|sd` (default `hd`), `--max-size <px>` (downscale,
   recommended — assets are 1024px), `--set <set>` (default scope for bare
   names), `--path` (treat each spec as a literal catalog path).
3. **Disambiguate** when a name matches more than one entry — the script
   prints the candidates; re-run with a `set:` prefix or a fuller path
   fragment (e.g. `"Legacy Spawn Eggs/Creeper_Spawn_Egg"`).
4. **Wire them in.** Reference the saved files as static assets
   (`<img src="/mc-icons/clock.png">`). For pixel-art crispness, pair the
   image with `image-rendering: pixelated`.

## Notes

- **Catalog sets**: `items` (tools, food, gear), `blocks`, `mobs`,
  `structures`, `paintings`, `modded_weapons`, `icons`, `interfaces`,
  `titles`, `backgrounds`, `gui`, `particles`.
- **Licensing** — the artwork is Minecraft / MC Legends / MC Dungeons,
  i.e. Mojang / Microsoft game assets that McIcons collects. Vendor it
  only into personal, non-commercial Minecraft projects, and keep the
  generated `manifest.json` as a provenance record. Do **not** add the
  GPL-2.0 `@klashdevelopment/mcicons` npm package — this skill needs
  only the public asset URLs, not that code.
- The catalog index is fetched live from the `klashdevelopment/mcicons`
  GitHub repo. If that is ever unavailable, download by exact catalog
  path with `--path`.
