// tellraw helpers for command feedback. Every component is JSON-encoded, so
// quotes/backslashes in interpolated text can't break out of the payload — the
// same neutralisation the chat bridge relies on.

import type { TellrawPart } from "./types.js";

// `[Beacon]` lead-in, matching the chat announcer's voice in-game.
export const BEACON_LABEL: TellrawPart = { text: "[Beacon] ", color: "green", bold: true };

export function text(value: string, color?: string): TellrawPart {
  return color ? { text: value, color } : { text: value };
}

// A clickable link component (used for the "view on map" confirmation).
export function linkPart(url: string, label?: string): TellrawPart {
  return {
    text: label ?? url,
    color: "aqua",
    underlined: true,
    clickEvent: { action: "open_url", value: url },
    hoverEvent: { action: "show_text", contents: "Open in your browser" },
  };
}

// Build the RCON `tellraw` command targeting a single player. `player` is a
// resolved Minecraft username (charset-validated upstream), safe to interpolate
// into the selector; the components are JSON-encoded.
export function tellrawTo(player: string, parts: TellrawPart[]): string {
  return `tellraw ${player} ${JSON.stringify(parts)}`;
}
