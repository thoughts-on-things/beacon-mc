#!/usr/bin/env python3
"""
mc-icons — fetch Minecraft icon assets from the McIcons / ccvaults catalog.

McIcons (https://ccvaults.com, by ccLeaf) hosts Minecraft item / block /
mob / etc. artwork. The path catalog lives in the GitHub repo
klashdevelopment/mcicons (src/paths/<set>.ts). Assets are served at:
  https://ccvaults.com/assets/<path>      — HD
  https://ccvaults.com/thumbnails/<path>  — SD

The artwork itself is Minecraft / MC Legends / MC Dungeons game art
(Mojang / Microsoft). Only vendor it into projects where that fan use is
appropriate — personal, non-commercial Minecraft tooling.

Stdlib only; no dependencies. See SKILL.md for usage.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

CATALOG_BASE = (
    "https://raw.githubusercontent.com/klashdevelopment/mcicons/main/src/paths"
)
ASSET_BASE = {
    "hd": "https://ccvaults.com/assets",
    "sd": "https://ccvaults.com/thumbnails",
}
SETS = [
    "items", "blocks", "mobs", "structures", "paintings", "modded_weapons",
    "icons", "interfaces", "titles", "backgrounds", "gui", "particles",
]
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"

_catalog: dict[str, list[str]] = {}


def http_get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "mc-icons-skill"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read()


def load_set(name: str) -> list[str]:
    """Catalog paths for one icon set, fetched + cached for the process."""
    if name not in SETS:
        sys.exit(f"error: unknown set '{name}' (known: {', '.join(SETS)})")
    if name not in _catalog:
        try:
            text = http_get(f"{CATALOG_BASE}/{name}.ts").decode("utf-8")
        except urllib.error.URLError as exc:
            sys.exit(f"error: could not fetch catalog set '{name}' — {exc}")
        _catalog[name] = re.findall(r'"([^"]+\.png)"', text)
    return _catalog[name]


def entry_name(path: str) -> str:
    """Filename of a catalog path, '%20' decoded and '.png' stripped."""
    return path.rsplit("/", 1)[-1].removesuffix(".png").replace("%20", " ")


def norm(text: str) -> str:
    """Normalise a name / query / path for matching."""
    return re.sub(r"[ _\-/.]+", " ", text.replace("%20", " ")).strip().lower()


def clean_filename(name: str) -> str:
    """Catalog name -> kebab-case '.png' filename."""
    return re.sub(r"[^a-z0-9]+", "-", norm(name)).strip("-") + ".png"


def resolve(query: str, sets: list[str]) -> tuple[str, str]:
    """Resolve a query to exactly one (set, path), or exit with guidance."""
    nq = norm(query)
    exact = [
        (s, p) for s in sets for p in load_set(s)
        if norm(entry_name(p)) == nq
    ]
    partial = [
        (s, p) for s in sets for p in load_set(s)
        if nq in norm(p) and norm(entry_name(p)) != nq
    ]
    matches = exact or partial
    if not matches:
        sys.exit(f"error: no catalog match for '{query}'")
    if len(matches) > 1:
        listed = "\n".join(f"    {s}: {p}" for s, p in matches[:25])
        sys.exit(
            f"error: '{query}' is ambiguous — {len(matches)} matches:\n{listed}\n"
            "  narrow it with a 'set:' prefix or a fuller path fragment."
        )
    return matches[0]


def download_asset(path: str, quality: str) -> bytes:
    url = f"{ASSET_BASE[quality]}/{path}"
    try:
        data = http_get(url)
    except urllib.error.URLError as exc:
        sys.exit(f"error: download failed for {url} — {exc}")
    if not data.startswith(PNG_MAGIC):
        sys.exit(f"error: {url} did not return a PNG ({len(data)} bytes)")
    return data


def resize_png(file: Path, max_size: int) -> None:
    """Downscale a PNG in place so its largest side is <= max_size.

    Catalog assets ship at 1024x1024 — far larger than a UI icon needs.
    Uses macOS `sips`; if unavailable the file is left at full resolution.
    """
    sips = shutil.which("sips")
    if not sips:
        print(f"  warn: 'sips' not found — {file.name} kept at full resolution")
        return
    subprocess.run(
        [sips, "-Z", str(max_size), str(file)],
        check=True,
        capture_output=True,
    )


def parse_spec(spec: str, default_set: str | None) -> tuple[str | None, str, str | None]:
    """Parse 'set:NAME=out' into (set | None, name, out | None)."""
    lhs, _, out = spec.partition("=")
    set_name, name = default_set, lhs
    prefix, sep, rest = lhs.partition(":")
    if sep and prefix in SETS:
        set_name, name = prefix, rest
    return set_name, name, (out or None)


def cmd_sets(_args: argparse.Namespace) -> None:
    print("\n".join(SETS))


def cmd_search(args: argparse.Namespace) -> None:
    sets = [args.set] if args.set else SETS
    nq = norm(args.query)
    hits = [
        (s, p) for s in sets for p in load_set(s) if nq in norm(p)
    ]
    if not hits:
        sys.exit(f"no matches for '{args.query}'")
    for s, p in hits[: args.limit]:
        print(f"  {s:14} {entry_name(p):28} {p}")
    extra = len(hits) - args.limit
    if extra > 0:
        print(f"  … {extra} more (raise --limit or narrow the query)")


def cmd_download(args: argparse.Namespace) -> None:
    dest = Path(args.dest)
    dest.mkdir(parents=True, exist_ok=True)
    manifest_path = dest / "manifest.json"
    manifest = (
        json.loads(manifest_path.read_text())
        if manifest_path.exists()
        else {}
    )
    manifest["source"] = (
        "McIcons / ccvaults.com — github.com/klashdevelopment/mcicons"
    )
    manifest["note"] = (
        "Artwork is Minecraft / MC Legends / MC Dungeons (Mojang / Microsoft)."
    )
    icons = manifest.setdefault("icons", {})

    print(f"Fetching {len(args.specs)} icon(s) from McIcons ({args.quality})…")
    for spec in args.specs:
        if args.path:
            path, _, out = spec.partition("=")
            set_name = "(path)"
        else:
            set_name, name, out = parse_spec(spec, args.set)
            set_name, path = resolve(name, [set_name] if set_name else SETS)
        out_name = out or clean_filename(entry_name(path))
        if not out_name.endswith(".png"):
            out_name += ".png"
        data = download_asset(path, args.quality)
        out_path = dest / out_name
        out_path.write_bytes(data)
        if args.max_size:
            resize_png(out_path, args.max_size)
        final_bytes = out_path.stat().st_size
        icons[out_name] = {
            "set": set_name,
            "path": path,
            "quality": args.quality,
            "bytes": final_bytes,
        }
        print(f"  saved {out_name}  ({set_name}: {entry_name(path)}, {final_bytes} B)")

    manifest_path.write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n"
    )
    print(f"\n{len(args.specs)} icon(s) -> {dest}/   (manifest.json updated)")


def main() -> None:
    parser = argparse.ArgumentParser(
        prog="fetch_icons.py",
        description="Fetch Minecraft icons from the McIcons / ccvaults catalog.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_sets = sub.add_parser("sets", help="list the catalog sets")
    p_sets.set_defaults(func=cmd_sets)

    p_search = sub.add_parser("search", help="search the catalog by name")
    p_search.add_argument("query")
    p_search.add_argument("--set", choices=SETS, help="restrict to one set")
    p_search.add_argument("--limit", type=int, default=40)
    p_search.set_defaults(func=cmd_search)

    p_dl = sub.add_parser("download", help="download icons into a directory")
    p_dl.add_argument("--dest", required=True, help="target directory")
    p_dl.add_argument("--quality", choices=["hd", "sd"], default="hd")
    p_dl.add_argument("--set", choices=SETS, help="default set scope for specs")
    p_dl.add_argument(
        "--max-size", type=int, metavar="PX",
        help="downscale each PNG so its longest side is <= PX (catalog "
             "assets ship at 1024px; UI icons rarely need over ~128)",
    )
    p_dl.add_argument(
        "--path", action="store_true",
        help="treat each spec as a literal catalog path, skipping the lookup",
    )
    p_dl.add_argument(
        "specs", nargs="+",
        help="NAME | NAME=out | set:NAME | set:NAME=out",
    )
    p_dl.set_defaults(func=cmd_download)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
