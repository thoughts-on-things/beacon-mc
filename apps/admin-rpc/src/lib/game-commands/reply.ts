// Text-component helpers for command feedback. Components are structured
// data, so interpolated text never needs escaping: the server control encodes
// them when it sends.

import type { TextComponentObject } from "../server/index.js";

// `[Beacon]` lead-in, matching the chat announcer's voice in-game.
export const BEACON_LABEL: TextComponentObject = { text: "[Beacon] ", color: "green", bold: true };

export function text(value: string, color?: string): TextComponentObject {
  return color ? { text: value, color } : { text: value };
}

// A clickable link component (used for the "view on map" confirmation).
export function linkPart(url: string, label?: string): TextComponentObject {
  return {
    text: label ?? url,
    color: "aqua",
    underlined: true,
    clickEvent: { action: "open_url", value: url },
    hoverEvent: { action: "show_text", contents: "Open in your browser" },
  };
}
