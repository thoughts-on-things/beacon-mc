"use client";

import * as React from "react";
import { Check, ChevronRight, Copy } from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";
import {
  hasFormatting,
  parseMinecraftFormatting,
  stripMinecraftFormatting,
  type FormattedSegment,
  type McColor,
} from "@beacon/shared/console-format";
import type { ConsoleLine } from "@/lib/console";
import { HighlightedCommand } from "./command-highlight";
import { isNamedMcColor, MC_COLOR_CLASS } from "./mc-colors";

export function ConsoleLineRow({
  line,
  isSelf,
  onRefill,
}: {
  line: ConsoleLine;
  isSelf: boolean;
  onRefill?: (command: string) => void;
}) {
  if (line.source === "command") {
    return (
      <li className="group relative grid grid-cols-[4rem_1fr] items-baseline gap-2 break-words pt-1">
        <span className="text-text-faint">{formatTime(line.ts)}</span>
        <span className="min-w-0">
          {line.actorName ? (
            <ActorChip name={line.actorName} isSelf={isSelf} />
          ) : null}
          <ChevronRight
            aria-hidden
            className="mr-0.5 inline size-3 -translate-y-px text-primary"
          />
          {onRefill ? (
            <button
              type="button"
              onClick={() => onRefill(line.message)}
              title="Click to edit and re-run"
              className="rounded-[2px] text-left font-medium hover:bg-primary/10 focus-visible:bg-primary/10"
            >
              <HighlightedCommand value={line.message} />
            </button>
          ) : (
            <span className="font-medium text-foreground">
              <HighlightedCommand value={line.message} />
            </span>
          )}
        </span>
        <LineCopyButton value={line.message} />
      </li>
    );
  }

  const tone =
    line.level === "error"
      ? "text-destructive"
      : line.level === "warn"
        ? "text-warning"
        : line.source === "reply"
          ? "text-primary/90"
          : "text-text-secondary";

  return (
    <li
      className={cn(
        "group relative grid grid-cols-[4rem_1fr] items-baseline gap-2 break-words",
        tone,
      )}
    >
      <span className="text-text-faint">{formatTime(line.ts)}</span>
      <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        <FormattedMessage text={line.message} />
      </span>
      <LineCopyButton value={line.message} />
    </li>
  );
}

function ActorChip({ name, isSelf }: { name: string; isSelf: boolean }) {
  return (
    <span
      className={cn(
        "mr-1.5 rounded-[2px] px-1",
        isSelf
          ? "bg-primary/15 text-accent-foreground"
          : "bg-mc-gold/15 text-mc-gold",
      )}
    >
      {name}
      {isSelf ? " (you)" : ""}
    </span>
  );
}

// Render server/plugin output, honouring legacy `§` colour/format codes. Plain
// lines (the common case) skip the parser and inherit the row's level tone.
function FormattedMessage({ text }: { text: string }) {
  if (!hasFormatting(text)) return <>{text}</>;
  return (
    <>
      {parseMinecraftFormatting(text).map((seg, i) => (
        <FormattedSpan key={i} seg={seg} />
      ))}
    </>
  );
}

function FormattedSpan({ seg }: { seg: FormattedSegment }) {
  const named = seg.color != null && isNamedMcColor(seg.color);
  // Custom `§x` hex colours aren't tokenisable — apply the data-driven value
  // inline (like a user-chosen colour), the one allowed inline-style exception.
  const style =
    seg.color != null && !named ? { color: seg.color } : undefined;
  return (
    <span
      className={cn(
        named ? MC_COLOR_CLASS[seg.color as McColor] : undefined,
        seg.bold && "font-semibold",
        seg.italic && "italic",
        seg.underline && "underline",
        seg.strikethrough && "line-through",
        seg.obfuscated && "select-none blur-[2px]",
      )}
      style={style}
    >
      {seg.text}
    </span>
  );
}

function LineCopyButton({ value }: { value: string }) {
  const [copied, setCopied] = React.useState(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(stripMinecraftFormatting(value));
      setCopied(true);
    } catch {
      /* clipboard blocked — nothing to do */
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1400);
  };

  return (
    <button
      type="button"
      onClick={copy}
      aria-label="Copy line"
      className={cn(
        "absolute right-0 top-0.5 rounded-[2px] border border-border-strong bg-background/90 p-1",
        "text-text-muted shadow-(--shadow-block-sm) transition-opacity",
        "opacity-0 pointer-events-none",
        "group-hover:opacity-100 group-hover:pointer-events-auto",
        "focus-visible:opacity-100 focus-visible:pointer-events-auto hover:text-foreground",
      )}
    >
      {copied ? (
        <Check className="size-3 text-primary" />
      ) : (
        <Copy className="size-3" />
      )}
    </button>
  );
}

export function formatTime(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}
