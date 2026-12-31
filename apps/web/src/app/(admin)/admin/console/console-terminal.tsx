"use client";

import * as React from "react";
import {
  ArrowDown,
  CornerDownLeft,
  Maximize2,
  Minimize2,
  Palette,
  Pin,
  Search,
  ShieldAlert,
  Terminal,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  StatusDot,
} from "@thoughts-on-things/beacon-ui";
import { classifyConsoleCommand } from "@beacon/shared/console";
import { runConsoleCommand } from "@/lib/actions/console";
import type { ConsoleLine } from "@/lib/console";
import {
  CONSOLE_FILTERS,
  filterConsole,
  type ConsoleFilter,
} from "@/lib/console-filters";
import { CommandInput } from "./command-input";
import { CommandPalette } from "./command-palette";
import { ConsoleLineRow } from "./console-line";
import {
  loadExpanded,
  loadHistory,
  loadMacros,
  loadSkin,
  saveExpanded,
  saveHistory,
  saveMacros,
  saveSkin,
} from "./console-prefs";
import {
  CONSOLE_SKINS,
  DEFAULT_SKIN,
  SKIN_PANE_CLASS,
  type ConsoleSkin,
} from "./console-skins";
import { useConsoleCatalog } from "./use-console-catalog";

// Keep the in-memory feed bounded; the server keeps a deeper tail.
const MAX_LINES = 1500;

// Prefill-only quick commands. Clicking sets the input and focuses it so the
// operator still presses Enter — nothing fires behind their back.
const QUICK_COMMANDS: { label: string; command: string }[] = [
  { label: "Who's online", command: "list" },
  { label: "Broadcast", command: "say " },
  { label: "Day", command: "time set day" },
  { label: "Clear weather", command: "weather clear" },
  { label: "Save world", command: "save-all" },
];

export function ConsoleTerminal({
  initialLog,
  initialSeq,
  operatorName,
  selfName,
}: {
  initialLog: ConsoleLine[];
  initialSeq: number;
  operatorName: string;
  // The caller's stored `user.name`, matched against each row's actorName to
  // mark "(you)" vs another operator. Distinct from operatorName (mc username).
  selfName: string;
}) {
  const [log, setLog] = React.useState<ConsoleLine[]>(initialLog);
  const [connected, setConnected] = React.useState(false);
  const [connEpoch, setConnEpoch] = React.useState(0);
  const [input, setInput] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState<string | null>(null);
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<ConsoleFilter>("all");
  const [expanded, setExpanded] = React.useState(false);
  const [atBottom, setAtBottom] = React.useState(true);
  const [unseen, setUnseen] = React.useState(0);
  const [macros, setMacros] = React.useState<string[]>([]);
  const [skin, setSkin] = React.useState<ConsoleSkin>(DEFAULT_SKIN);
  const [paletteOpen, setPaletteOpen] = React.useState(false);

  const sinceRef = React.useRef(initialSeq);
  const [history, setHistory] = React.useState<string[]>([]);
  const historyIdxRef = React.useRef<number | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const scrollerRef = React.useRef<HTMLDivElement | null>(null);
  const stickRef = React.useRef(true);

  const catalog = useConsoleCatalog();
  const completionCtx = React.useMemo(
    () => ({
      serverCommands: catalog.serverCommands,
      players: catalog.players,
      version: catalog.meta?.version,
    }),
    [catalog.serverCommands, catalog.players, catalog.meta?.version],
  );

  const visibleLog = React.useMemo(
    () => filterConsole(log, filter, query),
    [log, filter, query],
  );

  const appendLines = React.useCallback((incoming: ConsoleLine[]) => {
    if (incoming.length === 0) return;
    // Count lines that land while the operator is reading backlog, so the
    // jump-to-latest pill can say how many they haven't seen.
    if (!stickRef.current) setUnseen((u) => u + incoming.length);
    setLog((prev) => {
      const bySeq = new Map(prev.map((l) => [l.seq, l]));
      for (const line of incoming) bySeq.set(line.seq, line);
      const next = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
      return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
    });
  }, []);

  // Live stream. Manual reconnect (bump connEpoch) so we always resume from the
  // latest cursor rather than replaying from the original `since` on the
  // EventSource's automatic retry.
  React.useEffect(() => {
    const es = new EventSource(
      `/api/admin/console/stream?since=${sinceRef.current}`,
    );
    let reconnect: ReturnType<typeof setTimeout> | null = null;

    es.onopen = () => setConnected(true);
    es.addEventListener("log", (ev) => {
      try {
        const line = JSON.parse((ev as MessageEvent).data) as ConsoleLine;
        if (line.seq > sinceRef.current) sinceRef.current = line.seq;
        appendLines([line]);
      } catch {
        /* ignore */
      }
    });
    es.onerror = () => {
      setConnected(false);
      es.close();
      reconnect = setTimeout(() => setConnEpoch((e) => e + 1), 1500);
    };

    return () => {
      es.close();
      if (reconnect) clearTimeout(reconnect);
    };
  }, [connEpoch, appendLines]);

  // Restore per-browser preferences once, on mount. State-backed prefs are set
  // off the synchronous path so the first client render still matches the
  // server's (no hydration mismatch on the pane height/skin).
  React.useEffect(() => {
    queueMicrotask(() => {
      setHistory(loadHistory());
      setExpanded(loadExpanded());
      setMacros(loadMacros());
      setSkin(loadSkin());
    });
  }, []);

  // ⌘K / Ctrl-K toggles the command palette from anywhere on the page.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Sticky-to-bottom unless the operator has scrolled up to read backlog.
  React.useEffect(() => {
    const el = scrollerRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [visibleLog]);

  const onScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    stickRef.current = bottom;
    setAtBottom(bottom);
    if (bottom) setUnseen(0);
  };

  const scrollToBottom = () => {
    const el = scrollerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    stickRef.current = true;
    setAtBottom(true);
    setUnseen(0);
  };

  const toggleExpanded = () =>
    setExpanded((e) => {
      const next = !e;
      saveExpanded(next);
      return next;
    });

  const pinCurrent = () => {
    const cmd = input.trim();
    if (!cmd) return;
    setMacros((prev) => {
      if (prev.includes(cmd)) return prev;
      const next = [...prev, cmd];
      saveMacros(next);
      return next;
    });
  };

  const removeMacro = (cmd: string) =>
    setMacros((prev) => {
      const next = prev.filter((c) => c !== cmd);
      saveMacros(next);
      return next;
    });

  const chooseSkin = (next: ConsoleSkin) => {
    setSkin(next);
    saveSkin(next);
  };

  const send = React.useCallback(
    async (raw: string) => {
      const command = raw.trim();
      if (!command || pending) return;
      setPending(true);
      setError(null);
      setHistory((prev) => {
        const next = [...prev.filter((c) => c !== command), command];
        saveHistory(next);
        return next;
      });
      historyIdxRef.current = null;
      stickRef.current = true;
      const res = await runConsoleCommand(command);
      setPending(false);
      if (!res.ok) {
        setError(res.error);
      } else {
        setInput("");
      }
      inputRef.current?.focus();
    },
    [pending],
  );

  const submit = React.useCallback(() => {
    const command = input.trim();
    if (!command) return;
    if (classifyConsoleCommand(command).dangerous) {
      setConfirm(command);
      return;
    }
    void send(command);
  }, [input, send]);

  // History navigation, surfaced to CommandInput for ↑/↓ when its completion
  // dropdown is closed.
  const historyPrev = React.useCallback(() => {
    if (history.length === 0) return;
    const idx =
      historyIdxRef.current === null
        ? history.length - 1
        : Math.max(0, historyIdxRef.current - 1);
    historyIdxRef.current = idx;
    setInput(history[idx] ?? "");
  }, [history]);

  const historyNext = React.useCallback(() => {
    if (historyIdxRef.current === null) return;
    const idx = historyIdxRef.current + 1;
    if (idx >= history.length) {
      historyIdxRef.current = null;
      setInput("");
    } else {
      historyIdxRef.current = idx;
      setInput(history[idx] ?? "");
    }
  }, [history]);

  const prefill = (command: string) => {
    setInput(command);
    inputRef.current?.focus();
  };

  const classification = input.trim()
    ? classifyConsoleCommand(input)
    : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ConnectionBadge connected={connected} />
        <p className="text-2xs text-text-faint">
          Signed in as{" "}
          <span className="font-mono text-text-muted">{operatorName}</span> ·
          every command is audited
        </p>
      </div>

      <ConsoleToolbar
        filter={filter}
        onFilter={setFilter}
        query={query}
        onQuery={setQuery}
        expanded={expanded}
        onToggleExpand={toggleExpanded}
        skin={skin}
        onSkin={chooseSkin}
        onOpenPalette={() => setPaletteOpen(true)}
      />

      <div className="relative">
        <ConsolePane
          log={visibleLog}
          expanded={expanded}
          filteredEmpty={log.length > 0 && visibleLog.length === 0}
          skinClass={SKIN_PANE_CLASS[skin]}
          scrollerRef={scrollerRef}
          onScroll={onScroll}
          selfName={selfName}
          onRefill={prefill}
        />
        {!atBottom ? (
          <JumpToBottom unseen={unseen} onClick={scrollToBottom} />
        ) : null}
      </div>

      <MacroBar
        macros={macros}
        canPin={input.trim().length > 0}
        onPrefill={prefill}
        onPin={pinCurrent}
        onRemove={removeMacro}
      />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="space-y-2"
      >
        <div className="flex items-stretch gap-2">
          <CommandInput
            value={input}
            onChange={setInput}
            onSubmit={submit}
            ctx={completionCtx}
            pending={pending}
            inputRef={inputRef}
            onHistoryPrev={historyPrev}
            onHistoryNext={historyNext}
            placeholder="Run a server command, e.g. gamemode creative @s"
          />
          <Button type="submit" disabled={pending || input.trim().length === 0}>
            <CornerDownLeft className="size-3.5" />
            Run
          </Button>
        </div>

        {classification?.managedNote ? (
          <p className="flex items-start gap-1.5 text-2xs text-warning">
            <ShieldAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            {classification.managedNote}
          </p>
        ) : null}

        {error ? (
          <p
            role="alert"
            className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
      </form>

      <DangerConfirm
        command={confirm}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const cmd = confirm;
          setConfirm(null);
          if (cmd) void send(cmd);
        }}
      />

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        serverCommands={catalog.serverCommands}
        history={history}
        onPick={prefill}
      />
    </div>
  );
}

function ConnectionBadge({ connected }: { connected: boolean }) {
  return connected ? (
    <Badge tone="success" size="sm">
      <StatusDot tone="online" pulse size="xs" />
      <Wifi className="size-3" /> Live
    </Badge>
  ) : (
    <Badge tone="muted" size="sm">
      <WifiOff className="size-3" /> Reconnecting…
    </Badge>
  );
}

function ConsolePane({
  log,
  expanded,
  filteredEmpty,
  skinClass,
  scrollerRef,
  onScroll,
  selfName,
  onRefill,
}: {
  log: ConsoleLine[];
  expanded: boolean;
  filteredEmpty: boolean;
  skinClass: string;
  scrollerRef: React.MutableRefObject<HTMLDivElement | null>;
  onScroll: () => void;
  selfName: string;
  onRefill: (command: string) => void;
}) {
  return (
    <div
      ref={scrollerRef}
      onScroll={onScroll}
      className={cn(
        "overflow-y-auto rounded-block border border-border-strong",
        "p-3 font-mono text-2xs leading-relaxed",
        "shadow-[inset_0_2px_0_rgba(0,0,0,0.40),inset_0_-1px_0_rgba(255,255,255,0.04)]",
        "transition-[height] duration-(--duration-base) ease-(--ease-standard)",
        skinClass,
        expanded ? "h-[70vh]" : "h-[28rem]",
      )}
      role="log"
      aria-live="polite"
      aria-relevant="additions"
    >
      {log.length === 0 ? (
        <p className="flex items-center gap-1.5 text-text-faint">
          <Terminal className="size-3.5" aria-hidden />
          {filteredEmpty
            ? "No lines match this filter."
            : "Waiting for server output… run a command to get started."}
        </p>
      ) : (
        <ul className="space-y-0.5">
          {log.map((line) => (
            <ConsoleLineRow
              key={line.seq}
              line={line}
              isSelf={line.actorName != null && line.actorName === selfName}
              onRefill={onRefill}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function ConsoleToolbar({
  filter,
  onFilter,
  query,
  onQuery,
  expanded,
  onToggleExpand,
  skin,
  onSkin,
  onOpenPalette,
}: {
  filter: ConsoleFilter;
  onFilter: (filter: ConsoleFilter) => void;
  query: string;
  onQuery: (query: string) => void;
  expanded: boolean;
  onToggleExpand: () => void;
  skin: ConsoleSkin;
  onSkin: (skin: ConsoleSkin) => void;
  onOpenPalette: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Filter feed">
        {CONSOLE_FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            onClick={() => onFilter(f.value)}
            aria-pressed={filter === f.value}
            className={cn(
              "rounded-block border px-2 py-1 font-pixel text-2xs uppercase tracking-[0.1em]",
              "shadow-(--shadow-block-sm) transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              filter === f.value
                ? "border-primary/50 bg-primary/15 text-foreground"
                : "border-border-strong bg-card text-text-muted hover:text-foreground",
            )}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="ml-auto flex items-center gap-2">
        <button
          type="button"
          onClick={onOpenPalette}
          aria-label="Open command palette"
          className={cn(
            "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-block border border-border-strong bg-card px-2",
            "text-text-muted shadow-(--shadow-block-sm) transition-colors hover:text-foreground",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          <Terminal className="size-3.5" />
          <kbd className="font-display text-2xs">⌘K</kbd>
        </button>
        <div className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-text-faint"
          />
          <input
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder="Filter output…"
            aria-label="Filter console output"
            className={cn(
              "h-8 w-40 rounded-block border border-border-strong bg-muted/70 pl-7 pr-2 text-sm sm:w-52",
              "text-foreground placeholder:text-text-faint",
              "shadow-[inset_0_2px_0_rgba(0,0,0,0.40),inset_0_-1px_0_rgba(255,255,255,0.06)]",
              "outline-none focus-visible:border-ring",
            )}
          />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Console theme"
              className={cn(
                "inline-flex size-8 shrink-0 items-center justify-center rounded-block border border-border-strong bg-card",
                "text-text-muted shadow-(--shadow-block-sm) transition-colors hover:text-foreground",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              )}
            >
              <Palette className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Theme</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={skin}
              onValueChange={(value) => onSkin(value as ConsoleSkin)}
            >
              {CONSOLE_SKINS.map((s) => (
                <DropdownMenuRadioItem key={s.id} value={s.id}>
                  {s.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        <button
          type="button"
          onClick={onToggleExpand}
          aria-pressed={expanded}
          aria-label={expanded ? "Collapse console" : "Expand console"}
          className={cn(
            "inline-flex size-8 shrink-0 items-center justify-center rounded-block border border-border-strong bg-card",
            "text-text-muted shadow-(--shadow-block-sm) transition-colors hover:text-foreground",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          {expanded ? (
            <Minimize2 className="size-3.5" />
          ) : (
            <Maximize2 className="size-3.5" />
          )}
        </button>
      </div>
    </div>
  );
}

function MacroBar({
  macros,
  canPin,
  onPrefill,
  onPin,
  onRemove,
}: {
  macros: string[];
  canPin: boolean;
  onPrefill: (command: string) => void;
  onPin: () => void;
  onRemove: (command: string) => void;
}) {
  const chip =
    "rounded-block border px-2.5 py-1 font-pixel text-2xs uppercase tracking-[0.12em] " +
    "shadow-(--shadow-block-sm) transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {QUICK_COMMANDS.map((q) => (
        <button
          key={q.label}
          type="button"
          onClick={() => onPrefill(q.command)}
          className={cn(
            chip,
            "border-border-strong bg-card text-text-muted hover:border-primary/40 hover:text-foreground",
          )}
        >
          {q.label}
        </button>
      ))}

      {macros.map((cmd) => (
        <span
          key={cmd}
          className={cn(
            chip,
            "group inline-flex items-center gap-1 border-primary/40 bg-primary/10 text-foreground",
          )}
        >
          <button
            type="button"
            onClick={() => onPrefill(cmd)}
            title={cmd}
            className="max-w-[12rem] truncate font-mono normal-case tracking-normal"
          >
            {cmd}
          </button>
          <button
            type="button"
            onClick={() => onRemove(cmd)}
            aria-label={`Unpin ${cmd}`}
            className="text-text-faint hover:text-destructive"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}

      <button
        type="button"
        onClick={onPin}
        disabled={!canPin}
        title="Pin the current command"
        className={cn(
          chip,
          "inline-flex items-center gap-1 border-dashed border-border-strong bg-transparent text-text-muted",
          "hover:border-primary/40 hover:text-foreground disabled:opacity-40 disabled:hover:text-text-muted",
        )}
      >
        <Pin className="size-3" />
        Pin
      </button>
    </div>
  );
}

function JumpToBottom({
  unseen,
  onClick,
}: {
  unseen: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "absolute bottom-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-1.5",
        "rounded-block border border-primary/50 bg-card px-3 py-1.5",
        "font-pixel text-2xs uppercase tracking-wide text-foreground",
        "shadow-(--shadow-block-md) transition-shadow hover:shadow-(--shadow-block-glow)",
        "animate-(--animate-fade-in)",
      )}
    >
      <ArrowDown className="size-3.5 text-primary" />
      {unseen > 0 ? `${unseen} new` : "Jump to latest"}
    </button>
  );
}

function DangerConfirm({
  command,
  onCancel,
  onConfirm,
}: {
  command: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const info = command ? classifyConsoleCommand(command) : null;
  return (
    <Dialog open={command !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <p className="inline-flex w-fit items-center gap-1.5 rounded-block border border-warning/40 bg-warning/10 px-2.5 py-1 font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-warning shadow-(--shadow-block-sm)">
            <ShieldAlert className="size-3.5" aria-hidden />
            Confirm command
          </p>
          <DialogTitle>Run this command?</DialogTitle>
          <DialogDescription>
            This is a high-impact command. Double-check before sending it to the
            live server.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <pre className="overflow-x-auto rounded-block border border-border-strong bg-background/70 px-3 py-2 font-mono text-xs text-foreground">
            {command}
          </pre>
          {info?.lifecycle ? (
            <p className="text-2xs text-text-muted">
              Stopping or restarting from here bypasses Beacon&apos;s managed
              lifecycle. The Server page tracks restarts with backups and a
              warning countdown.
            </p>
          ) : null}
          {info?.managedNote ? (
            <p className="text-2xs text-warning">{info.managedNote}</p>
          ) : null}
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              Cancel
            </Button>
          </DialogClose>
          <Button type="button" variant="destructive" onClick={onConfirm}>
            <CornerDownLeft className="size-3.5" />
            Run anyway
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
