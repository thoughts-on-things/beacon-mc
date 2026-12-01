// Parse Minecraft's legacy `§` formatting codes into styled segments so the
// console can render coloured server/plugin output instead of printing the raw
// control codes. Dependency-free (runs on the client). Vanilla command replies
// are usually plain, but plugins, `say`/`tellraw` echoes, MOTDs and kick
// messages lean on `§` colours heavily — rendering them is what makes the feed
// read like the in-game chat rather than a log dump.
//
// Handles the 16 colour codes, the formatting codes (bold/italic/underline/
// strikethrough/obfuscated), reset (`§r`), and the modern hex form
// `§x§r§r§g§g§b§b` that newer servers emit for custom colours.

export type McColor =
  | "black"
  | "dark_blue"
  | "dark_green"
  | "dark_aqua"
  | "dark_red"
  | "dark_purple"
  | "gold"
  | "gray"
  | "dark_gray"
  | "blue"
  | "green"
  | "aqua"
  | "red"
  | "light_purple"
  | "yellow"
  | "white";

export type FormattedSegment = {
  text: string;
  // A named vanilla colour, a `#rrggbb` custom colour, or null to inherit.
  color: McColor | string | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  obfuscated: boolean;
};

const COLOR_BY_CODE: Record<string, McColor> = {
  "0": "black",
  "1": "dark_blue",
  "2": "dark_green",
  "3": "dark_aqua",
  "4": "dark_red",
  "5": "dark_purple",
  "6": "gold",
  "7": "gray",
  "8": "dark_gray",
  "9": "blue",
  a: "green",
  b: "aqua",
  c: "red",
  d: "light_purple",
  e: "yellow",
  f: "white",
};

const SECTION = "§"; // §

type Style = Omit<FormattedSegment, "text">;

const RESET: Style = {
  color: null,
  bold: false,
  italic: false,
  underline: false,
  strikethrough: false,
  obfuscated: false,
};

// True when a string contains any `§` control code worth parsing.
export function hasFormatting(input: string): boolean {
  return input.includes(SECTION);
}

export function parseMinecraftFormatting(input: string): FormattedSegment[] {
  if (!input.includes(SECTION)) {
    return [{ text: input, ...RESET }];
  }

  const segments: FormattedSegment[] = [];
  let style: Style = { ...RESET };
  let buf = "";

  const flush = () => {
    if (buf.length > 0) {
      segments.push({ text: buf, ...style });
      buf = "";
    }
  };

  for (let i = 0; i < input.length; i++) {
    if (input[i] !== SECTION || i + 1 >= input.length) {
      buf += input[i];
      continue;
    }
    const code = input[i + 1]!.toLowerCase();

    // Modern hex: §x§r§r§g§g§b§b (7 §-pairs → one colour).
    if (code === "x") {
      const hex = readHexColor(input, i);
      if (hex) {
        flush();
        style = { ...RESET, color: hex.value };
        i += hex.consumed - 1;
        continue;
      }
    }

    if (code in COLOR_BY_CODE) {
      flush();
      // A colour code resets formatting back to plain, then applies the colour.
      style = { ...RESET, color: COLOR_BY_CODE[code]! };
      i++;
      continue;
    }

    switch (code) {
      case "l":
        flush();
        style = { ...style, bold: true };
        i++;
        continue;
      case "o":
        flush();
        style = { ...style, italic: true };
        i++;
        continue;
      case "n":
        flush();
        style = { ...style, underline: true };
        i++;
        continue;
      case "m":
        flush();
        style = { ...style, strikethrough: true };
        i++;
        continue;
      case "k":
        flush();
        style = { ...style, obfuscated: true };
        i++;
        continue;
      case "r":
        flush();
        style = { ...RESET };
        i++;
        continue;
      default:
        // Unknown code — drop the `§` and the code, like the vanilla client.
        i++;
        continue;
    }
  }
  flush();
  return segments.length > 0 ? segments : [{ text: "", ...RESET }];
}

// Read a §x§r§r§g§g§b§b run starting at the `§x`. Returns the `#rrggbb` value
// and how many characters of `input` it consumed, or null if malformed.
function readHexColor(
  input: string,
  start: number,
): { value: string; consumed: number } | null {
  // Expect 7 pairs: §x then 6× §<hexdigit>.
  let hex = "";
  let i = start + 2; // skip the leading §x
  for (let pair = 0; pair < 6; pair++) {
    if (input[i] !== SECTION || i + 1 >= input.length) return null;
    const d = input[i + 1]!;
    if (!/[0-9a-fA-F]/.test(d)) return null;
    hex += d;
    i += 2;
  }
  return { value: `#${hex.toLowerCase()}`, consumed: i - start };
}

// Strip every `§` code, leaving plain text (for copy-to-clipboard and search).
export function stripMinecraftFormatting(input: string): string {
  if (!input.includes(SECTION)) return input;
  return parseMinecraftFormatting(input)
    .map((s) => s.text)
    .join("");
}
