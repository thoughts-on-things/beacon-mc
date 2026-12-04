"use client";

import * as React from "react";
import { AlertTriangle, History, Search, Terminal } from "lucide-react";

import { cn, Dialog, DialogContent, DialogTitle } from "@thoughts-on-things/beacon-ui";
import { CONSOLE_COMMAND_CATALOG } from "@beacon/shared/console-catalog";
import { classifyConsoleCommand } from "@beacon/shared/console";

type Source = "history" | "catalog" | "server";

type PaletteItem = {
  command: string;
  // What lands in the input when picked: a full history line as-is, or a bare
  // command name + a trailing space ready for arguments.
  insert: string;
  summary?: string;
  source: Source;
  dangerous: boolean;
};

const MAX_RESULTS = 100;

function buildItems(
  serverCommands: readonly string[],
  history: readonly string[],
): PaletteItem[] {
  const items: PaletteItem[] = [];
  const seenHistory = new Set<string>();

  // Recent history first, newest-first, deduped.
  for (let i = history.length - 1; i >= 0; i--) {
    const cmd = history[i]!;
    if (seenHistory.has(cmd)) continue;
    seenHistory.add(cmd);
    items.push({
      command: cmd,
      insert: cmd,
      source: "history",
      dangerous: classifyConsoleCommand(cmd).dangerous,
    });
  }

  const catalogNames = new Set<string>();
  for (const spec of CONSOLE_COMMAND_CATALOG) {
    catalogNames.add(spec.name);
    items.push({
      command: spec.name,
      insert: `${spec.name} `,
      summary: spec.summary,
      source: "catalog",
      dangerous: classifyConsoleCommand(spec.name).dangerous,
    });
  }

  for (const name of serverCommands) {
    if (catalogNames.has(name)) continue;
    items.push({
      command: name,
      insert: `${name} `,
      source: "server",
      dangerous: classifyConsoleCommand(name).dangerous,
    });
  }

  return items;
}

function filterItems(items: PaletteItem[], query: string): PaletteItem[] {
  const q = query.trim().toLowerCase();
  if (q === "") return items.slice(0, MAX_RESULTS);
  const ranked: { item: PaletteItem; rank: number; i: number }[] = [];
  items.forEach((item, i) => {
    const c = item.command.toLowerCase();
    const s = item.summary?.toLowerCase() ?? "";
    let rank = -1;
    if (c.startsWith(q)) rank = 0;
    else if (c.includes(q)) rank = 1;
    else if (s.includes(q)) rank = 2;
    if (rank >= 0) ranked.push({ item, rank, i });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.i - b.i);
  return ranked.slice(0, MAX_RESULTS).map((r) => r.item);
}

const SOURCE_LABEL: Record<Source, string> = {
  history: "Recent",
  catalog: "Command",
  server: "Server",
};

export function CommandPalette({
  open,
  onOpenChange,
  serverCommands,
  history,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  serverCommands: readonly string[];
  history: readonly string[];
  onPick: (insert: string) => void;
}) {
  const [query, setQuery] = React.useState("");
  const [active, setActive] = React.useState(0);
  const listRef = React.useRef<HTMLUListElement | null>(null);

  const items = React.useMemo(
    () => buildItems(serverCommands, history),
    [serverCommands, history],
  );
  const filtered = React.useMemo(
    () => filterItems(items, query),
    [items, query],
  );
  const activeIndex = filtered.length
    ? Math.min(active, filtered.length - 1)
    : 0;

  React.useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${activeIndex}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const pick = (item: PaletteItem | undefined) => {
    if (!item) return;
    onPick(item.insert);
    onOpenChange(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (filtered.length ? (a + 1) % filtered.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) =>
        filtered.length ? (a - 1 + filtered.length) % filtered.length : 0,
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(filtered[activeIndex]);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="gap-0 p-0"
        // Reset state and land focus on the search field each time it opens.
        onOpenAutoFocus={() => {
          setQuery("");
          setActive(0);
        }}
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <div className="flex items-center gap-2 border-b border-border-strong px-3">
          <Search aria-hidden className="size-4 shrink-0 text-text-faint" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search commands…"
            aria-label="Search commands"
            autoComplete="off"
            spellCheck={false}
            className="h-11 w-full bg-transparent font-mono text-sm text-foreground outline-none placeholder:text-text-faint"
          />
        </div>

        <ul ref={listRef} className="max-h-[min(60vh,24rem)] overflow-y-auto p-1">
          {filtered.length === 0 ? (
            <li className="flex items-center gap-1.5 px-2 py-6 text-sm text-text-faint">
              <Terminal className="size-3.5" aria-hidden /> No matching commands.
            </li>
          ) : (
            filtered.map((item, i) => (
              <li key={`${item.source}-${item.command}-${i}`}>
                <button
                  type="button"
                  data-index={i}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(item)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-[2px] px-2 py-2 text-left",
                    i === activeIndex ? "bg-primary/15" : "hover:bg-secondary/40",
                  )}
                >
                  {item.source === "history" ? (
                    <History className="size-3.5 shrink-0 text-text-faint" aria-hidden />
                  ) : (
                    <Terminal className="size-3.5 shrink-0 text-primary" aria-hidden />
                  )}
                  <span className="truncate font-mono text-sm text-foreground">
                    {item.command}
                  </span>
                  {item.dangerous ? (
                    <AlertTriangle
                      className="size-3 shrink-0 text-warning"
                      aria-label="High-impact"
                    />
                  ) : null}
                  {item.summary ? (
                    <span className="truncate pl-1 text-2xs text-text-muted">
                      {item.summary}
                    </span>
                  ) : null}
                  <span className="ml-auto shrink-0 pl-2 font-pixel text-2xs uppercase tracking-[0.12em] text-text-faint">
                    {SOURCE_LABEL[item.source]}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
