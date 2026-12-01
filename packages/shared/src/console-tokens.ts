// Lexer for a single Minecraft server command line. Dependency-free on purpose:
// imported by the web *client* (syntax highlighting + completion) as well as
// server code, so it must not pull in node/db/react — same rule as console.ts.
//
// This is deliberately *lexical*, not a Brigadier parser: it splits a line into
// typed spans for highlighting and figures out which token the caret sits in so
// the completion engine can offer the next argument. It understands the shapes
// that actually matter for colouring a command line — selectors (`@a[...]`),
// coordinates (`~ ~1 ^0.5`), numbers, quoted strings, NBT/JSON blobs, and
// namespaced ids — and keeps bracketed/quoted spans together even when they
// contain spaces (an NBT `{Name:"a b"}` is one token, not three).

export type TokenKind =
  | "command" // the leading verb
  | "selector" // @a @p @r @s @e (+ optional [...] predicate)
  | "coord" // ~ ~1 ^0.5
  | "number" // 12, -3, 4.5
  | "string" // "quoted span"
  | "json" // {...} or [...] NBT / component blob
  | "id" // namespaced id, e.g. minecraft:diamond_sword
  | "word"; // anything else (literals, plain names)

export type Token = {
  text: string;
  start: number;
  end: number; // exclusive
  kind: TokenKind;
};

// Split a line into whitespace-separated tokens, but never split inside a
// quoted string or a bracketed/braced span. `@a[team=red]`, `{Count:1b}` and
// `"hello world"` each stay a single token.
function scan(input: string): { text: string; start: number; end: number }[] {
  const out: { text: string; start: number; end: number }[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = -1;

  const flush = (end: number) => {
    if (start >= 0) {
      out.push({ text: input.slice(start, end), start, end });
      start = -1;
    }
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) {
      if (ch === "\\") {
        i++; // skip escaped char
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (start < 0) start = i;
      quote = ch;
      continue;
    }
    if (ch === "{" || ch === "[" || ch === "(") {
      if (start < 0) start = i;
      depth++;
      continue;
    }
    if (ch === "}" || ch === "]" || ch === ")") {
      if (start < 0) start = i;
      if (depth > 0) depth--;
      continue;
    }
    if (depth === 0 && /\s/.test(ch)) {
      flush(i);
      continue;
    }
    if (start < 0) start = i;
  }
  flush(input.length);
  return out;
}

const NUMBER_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)$/;
const ID_RE = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/i;

function classify(text: string, index: number): TokenKind {
  if (index === 0) return "command";
  const head = text[0]!;
  if (head === "@") return "selector";
  if (head === "~" || head === "^") return "coord";
  if (head === '"' || head === "'") return "string";
  if (head === "{" || head === "[") return "json";
  if (NUMBER_RE.test(text)) return "number";
  if (ID_RE.test(text)) return "id";
  return "word";
}

// Full token list with highlight kinds. The leading `/` (if present) is folded
// into the command token.
export function tokenizeCommand(input: string): Token[] {
  return scan(input).map((t, i) => ({ ...t, kind: classify(t.text, i) }));
}

export type CompletionTarget = {
  // All whitespace-separated tokens on the line (verb-first).
  tokens: string[];
  // Index of the token the caret is editing. 0 is the verb. When the caret
  // sits in trailing whitespace, this is the index of the *next* (empty) token.
  activeIndex: number;
  // The partial text of the active token left of the caret.
  partial: string;
  // The span an accepted completion should replace.
  replaceStart: number;
  replaceEnd: number;
};

// Resolve what the caret is currently completing. Drives the completion engine:
// `activeIndex === 0` means "completing the verb"; otherwise it's the Nth
// argument after the verb.
export function completionTarget(input: string, caret: number): CompletionTarget {
  const pos = Math.max(0, Math.min(caret, input.length));
  const toks = scan(input);
  const tokens = toks.map((t) => t.text);

  // Caret inside (or at the trailing edge of) an existing token.
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (pos > t.start && pos <= t.end) {
      return {
        tokens,
        activeIndex: i,
        partial: input.slice(t.start, pos),
        replaceStart: t.start,
        replaceEnd: t.end,
      };
    }
    if (pos <= t.start) {
      // Caret in the whitespace *before* this token: starting a fresh token.
      return {
        tokens,
        activeIndex: i,
        partial: "",
        replaceStart: pos,
        replaceEnd: pos,
      };
    }
  }

  // Caret in trailing whitespace (or empty input): a brand-new token at the end.
  return {
    tokens,
    activeIndex: toks.length,
    partial: "",
    replaceStart: pos,
    replaceEnd: pos,
  };
}
