"use client";

import * as React from "react";
import { AlertTriangle, ShieldAlert } from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";
import { completionTarget } from "@beacon/shared/console-tokens";
import {
  getCompletions,
  ghostSuffix,
  type Completion,
  type CompletionContext,
} from "@beacon/shared/console-complete";
import { HighlightedCommand } from "./command-highlight";

// Field box-model — kept byte-identical between the real <input> and the
// highlight mirror behind it so coloured glyphs sit exactly under the caret.
// The mobile 16px is deliberate (not a missing token): anything smaller makes
// iOS Safari auto-zoom the viewport when the input focuses.
const FIELD =
  "h-11 sm:h-10 pl-8 pr-3 text-[16px] sm:text-sm font-mono leading-none";

const KIND_DOT: Record<Completion["kind"], string> = {
  command: "bg-primary",
  literal: "bg-mc-gold",
  player: "bg-mc-emerald",
  selector: "bg-mc-diamond",
  argument: "bg-text-faint",
};

export type CommandInputProps = {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  ctx: CompletionContext;
  pending?: boolean;
  placeholder?: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  onHistoryPrev: () => void;
  onHistoryNext: () => void;
};

export function CommandInput({
  value,
  onChange,
  onSubmit,
  ctx,
  pending,
  placeholder,
  inputRef,
  onHistoryPrev,
  onHistoryNext,
}: CommandInputProps) {
  const innerRef = React.useRef<HTMLInputElement | null>(null);
  const mirrorRef = React.useRef<HTMLSpanElement | null>(null);
  const lastValue = React.useRef(value);
  const pendingCaret = React.useRef<number | null>(null);

  const [caret, setCaret] = React.useState(value.length);
  const [focused, setFocused] = React.useState(false);
  const [dismissed, setDismissed] = React.useState(false);
  const [active, setActive] = React.useState(0);

  const setRefs = React.useCallback(
    (el: HTMLInputElement | null) => {
      innerRef.current = el;
      if (inputRef) inputRef.current = el;
    },
    [inputRef],
  );

  // Keep the mirror scrolled in lockstep with the input so long lines stay
  // aligned under the caret.
  const syncScroll = React.useCallback(() => {
    const el = innerRef.current;
    const mirror = mirrorRef.current;
    if (el && mirror) mirror.style.transform = `translateX(${-el.scrollLeft}px)`;
  }, []);

  const syncCaret = React.useCallback(() => {
    const el = innerRef.current;
    if (el) setCaret(el.selectionStart ?? el.value.length);
    syncScroll();
  }, [syncScroll]);

  // Apply a programmatic caret after an accept, and snap to end on external
  // value changes (history navigation, quick-command prefill).
  React.useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    if (pendingCaret.current != null) {
      const c = pendingCaret.current;
      pendingCaret.current = null;
      lastValue.current = value;
      el.setSelectionRange(c, c);
      setCaret(c);
      syncScroll();
      return;
    }
    if (value !== lastValue.current) {
      lastValue.current = value;
      el.setSelectionRange(value.length, value.length);
      setCaret(value.length);
      syncScroll();
    }
  }, [value, syncScroll]);

  const target = React.useMemo(
    () => completionTarget(value, caret),
    [value, caret],
  );
  const completion = React.useMemo(
    () => getCompletions(value, caret, ctx),
    [value, caret, ctx],
  );

  // Don't auto-pop the full command list on an empty prompt; everything else
  // (a typed verb, an argument slot) is fair game.
  const emptyVerb =
    target.activeIndex === 0 && target.partial.replace(/^\//, "") === "";
  const items = React.useMemo(
    () => (emptyVerb ? [] : completion.items),
    [emptyVerb, completion.items],
  );
  const open = focused && !dismissed && items.length > 0;
  // Clamp at render rather than resetting via an effect: as the list narrows
  // while typing, a stale-high selection just snaps back to the last row.
  const activeIndex = items.length ? Math.min(active, items.length - 1) : 0;

  // Inline ghost: the remainder of the highlighted suggestion (when open) or the
  // front-runner (when closed) — only when the caret sits at the very end.
  const ghost = React.useMemo(() => {
    if (caret !== value.length || completion.replaceEnd !== value.length) return "";
    if (open) {
      const best = items[activeIndex]?.value ?? "";
      const partial = value.slice(completion.replaceStart);
      const lower = best.toLowerCase();
      const pl = partial.toLowerCase();
      return lower.startsWith(pl) && lower !== pl ? best.slice(partial.length) : "";
    }
    return ghostSuffix(value, caret, ctx);
  }, [open, items, activeIndex, value, caret, completion, ctx]);

  const commit = React.useCallback(
    (text: string, replaceStart: number, replaceEnd: number, trailingSpace: boolean) => {
      const insert = text + (trailingSpace ? " " : "");
      const next = value.slice(0, replaceStart) + insert + value.slice(replaceEnd);
      pendingCaret.current = replaceStart + insert.length;
      lastValue.current = next;
      onChange(next);
    },
    [value, onChange],
  );

  const acceptItem = React.useCallback(
    (item: Completion) => {
      commit(item.value, completion.replaceStart, completion.replaceEnd, true);
      setDismissed(false);
      setActive(0);
    },
    [commit, completion.replaceStart, completion.replaceEnd],
  );

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const el = e.target;
    lastValue.current = el.value;
    onChange(el.value);
    setCaret(el.selectionStart ?? el.value.length);
    setDismissed(false);
    setActive(0);
    requestAnimationFrame(syncScroll);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === " ") {
      e.preventDefault();
      setDismissed(false);
      return;
    }
    if (open) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((activeIndex + 1) % items.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((activeIndex - 1 + items.length) % items.length);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const item = items[activeIndex];
        if (item) acceptItem(item);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const item = items[activeIndex];
        const token = value.slice(completion.replaceStart, completion.replaceEnd);
        // Accepting a suggestion that already equals what's typed is a no-op, so
        // reserve Enter for submitting a fully-typed command (e.g. `list`) like a
        // real console; Tab/click still accept a genuine completion.
        if (item && item.value.toLowerCase() !== token.toLowerCase()) {
          acceptItem(item);
        } else {
          setDismissed(true);
          onSubmit();
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissed(true);
        return;
      }
    } else {
      if (e.key === "Tab" && ghost) {
        e.preventDefault();
        commit(value.slice(completion.replaceStart) + ghost, completion.replaceStart, completion.replaceEnd, false);
        setDismissed(true);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        onHistoryPrev();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        onHistoryNext();
        return;
      }
    }
    if (e.key === "Enter") {
      e.preventDefault();
      onSubmit();
    }
  };

  return (
    <div className="relative flex-1">
      <ChevronGlyph />
      {/* Highlight mirror behind the transparent input. */}
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 flex items-center overflow-hidden",
          "rounded-block border border-transparent",
          FIELD,
        )}
      >
        <span ref={mirrorRef} className="whitespace-pre will-change-transform">
          <HighlightedCommand value={value} />
          {ghost ? <span className="text-text-faint">{ghost}</span> : null}
        </span>
      </div>

      <input
        ref={setRefs}
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onKeyUp={syncCaret}
        onClick={syncCaret}
        onSelect={syncCaret}
        onScroll={syncScroll}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder={placeholder}
        aria-label="Console command"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls="console-completions"
        aria-activedescendant={open ? `console-completion-${active}` : undefined}
        className={cn(
          "flex w-full min-w-0 rounded-block border border-border-strong bg-muted/70",
          FIELD,
          "text-transparent caret-foreground",
          "shadow-[inset_0_2px_0_rgba(0,0,0,0.40),inset_0_-1px_0_rgba(255,255,255,0.06)]",
          "transition-[border-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard)",
          "outline-none placeholder:text-text-faint",
          "focus-visible:border-ring focus-visible:shadow-[inset_0_2px_0_rgba(0,0,0,0.40),inset_0_-1px_0_rgba(255,255,255,0.06),0_0_0_3px_color-mix(in_oklab,var(--color-ring)_22%,transparent)]",
          "selection:bg-primary/30 selection:text-transparent",
          "disabled:cursor-not-allowed disabled:opacity-60",
        )}
        disabled={pending}
      />

      {open ? (
        <CompletionList
          items={items}
          active={activeIndex}
          onHover={setActive}
          onPick={acceptItem}
        />
      ) : null}
    </div>
  );
}

function ChevronGlyph() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className="pointer-events-none absolute left-2.5 top-1/2 z-10 size-4 -translate-y-1/2 text-primary"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

function CompletionList({
  items,
  active,
  onHover,
  onPick,
}: {
  items: Completion[];
  active: number;
  onHover: (index: number) => void;
  onPick: (item: Completion) => void;
}) {
  const ref = React.useRef<HTMLUListElement | null>(null);
  React.useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return (
    <ul
      ref={ref}
      id="console-completions"
      role="listbox"
      className={cn(
        "absolute left-0 top-full z-50 mt-1 max-h-64 w-full overflow-y-auto",
        "rounded-block border border-border-strong bg-popover p-1",
        "shadow-(--shadow-block-md)",
        "animate-(--animate-fade-in)",
      )}
    >
      {items.map((item, i) => (
        <li
          key={`${item.kind}-${item.value}`}
          id={`console-completion-${i}`}
          data-index={i}
          role="option"
          aria-selected={i === active}
          onMouseEnter={() => onHover(i)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(item)}
          className={cn(
            "flex cursor-pointer items-center gap-2 rounded-[2px] px-2 py-1.5",
            i === active ? "bg-primary/15" : "hover:bg-secondary/40",
          )}
        >
          <span
            aria-hidden
            className={cn("size-1.5 shrink-0 rounded-full", KIND_DOT[item.kind])}
          />
          <span className="font-mono text-xs text-foreground">{item.value}</span>
          {item.managed ? (
            <ShieldAlert className="size-3 shrink-0 text-warning" aria-label="Beacon-managed" />
          ) : null}
          {item.dangerous && !item.managed ? (
            <AlertTriangle className="size-3 shrink-0 text-warning" aria-label="High-impact" />
          ) : null}
          {item.detail ? (
            <span className="ml-auto truncate pl-2 text-2xs text-text-muted">
              {item.detail}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
