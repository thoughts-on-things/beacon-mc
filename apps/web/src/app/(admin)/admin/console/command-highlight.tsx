"use client";

import * as React from "react";
import { tokenizeCommand, type TokenKind } from "@beacon/shared/console-tokens";

// Token kind → colour, drawn from the existing palette (no new tokens). Shared
// by the live command input (highlight mirror) and the echoed command rows in
// the feed so a command reads the same way going in and coming back out. The
// literal class strings keep Tailwind's scanner happy.
export const TOKEN_CLASS: Record<TokenKind, string> = {
  command: "text-primary",
  selector: "text-mc-diamond",
  coord: "text-mc-gold",
  number: "text-mc-gold",
  string: "text-mc-emerald",
  json: "text-warning",
  id: "text-mc-diamond",
  word: "text-foreground",
};

// Render a command string with each lexical token coloured by kind, preserving
// the whitespace between tokens.
export function HighlightedCommand({ value }: { value: string }) {
  const tokens = tokenizeCommand(value);
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  tokens.forEach((t, i) => {
    if (t.start > cursor) {
      parts.push(<span key={`gap-${i}`}>{value.slice(cursor, t.start)}</span>);
    }
    parts.push(
      <span key={`tok-${i}`} className={TOKEN_CLASS[t.kind]}>
        {t.text}
      </span>,
    );
    cursor = t.end;
  });
  if (cursor < value.length) {
    parts.push(<span key="tail">{value.slice(cursor)}</span>);
  }
  return <>{parts}</>;
}
