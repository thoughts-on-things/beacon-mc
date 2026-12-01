import { spawn, type ChildProcess } from "node:child_process";
import { Box, Text, useInput, useWindowSize } from "ink";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ensureIngressNetwork } from "../../ingress.js";
import { composeArgs, projectComposeOptions } from "../../project.js";
import { stripAnsi } from "../../tui-runner.js";
import { color, glyph } from "../theme.js";

export type LogViewerProps = {
  cwd: string;
  onExit: () => void;
};

type LogLine = {
  /** Monotonic id so React's keying doesn't collide on duplicate text. */
  id: number;
  /** Service name parsed from docker compose's `service  | …` prefix. */
  service: string;
  text: string;
};

type ServiceFilter = "all" | "minecraft" | "admin-rpc" | "web";

const RING_CAPACITY = 5000;
const FLUSH_INTERVAL_MS = 100;
const SERVICE_KEYS: Array<{ key: string; filter: ServiceFilter; label: string }> = [
  { key: "0", filter: "all", label: "All" },
  { key: "1", filter: "minecraft", label: "MC" },
  { key: "2", filter: "admin-rpc", label: "RPC" },
  { key: "3", filter: "web", label: "Web" },
];

export function LogViewer({ cwd, onExit }: LogViewerProps): ReactNode {
  const { columns, rows } = useWindowSize();
  // Reserve rows for header (1), filter chips (1), divider (1), footer (1), padding (2).
  const visibleRows = Math.max(6, rows - 6);

  const [lines, setLines] = useState<LogLine[]>([]);
  const [follow, setFollow] = useState(true);
  const [filter, setFilter] = useState<ServiceFilter>("all");
  const [offset, setOffset] = useState(0); // 0 == bottom; positive == scrolled up
  const [status, setStatus] = useState<"starting" | "live" | "exited" | "error">("starting");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const pendingRef = useRef<LogLine[]>([]);
  const nextIdRef = useRef(0);
  const carryRef = useRef<string>("");

  // Spawn `docker compose logs` once for the viewer's lifetime.
  useEffect(() => {
    let child: ChildProcess | null = null;
    let cancelled = false;

    setStatus("starting");
    setErrorMessage(null);

    const append = (chunk: Buffer) => {
      if (cancelled) return;
      const text = carryRef.current + chunk.toString("utf8");
      const parts = text.split("\n");
      carryRef.current = parts.pop() ?? "";
      for (const raw of parts) {
        const clean = stripAnsi(raw).replace(/\r$/, "");
        if (clean.length === 0) continue;
        const parsed = parseDockerComposeLine(clean);
        pendingRef.current.push({ id: nextIdRef.current++, ...parsed });
      }
    };

    const start = async () => {
      try {
        const composeOptions = await projectComposeOptions(cwd);
        if (composeOptions.sharedIngress) await ensureIngressNetwork();
        if (cancelled) return;
        child = spawn("docker", composeArgs(["logs", "--follow", "--no-color", "--tail", "200"], composeOptions), {
          cwd,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (err) {
        if (cancelled) return;
        setStatus("error");
        setErrorMessage(err instanceof Error ? err.message : String(err));
        return;
      }

      setStatus("live");
      child.stdout?.on("data", append);
      child.stderr?.on("data", append);
      child.on("error", (err) => {
        if (cancelled) return;
        setStatus("error");
        setErrorMessage(err.message);
      });
      child.on("close", () => {
        if (cancelled) return;
        setStatus("exited");
      });
    };

    void start();

    return () => {
      cancelled = true;
      try {
        child?.kill("SIGTERM");
      } catch {
        // Already gone.
      }
    };
  }, [cwd]);

  // Throttled flush from the ref buffer into React state, capped at the ring.
  useEffect(() => {
    const timer = setInterval(() => {
      if (pendingRef.current.length === 0) return;
      const incoming = pendingRef.current;
      pendingRef.current = [];
      setLines((prev) => {
        const merged = prev.concat(incoming);
        return merged.length > RING_CAPACITY ? merged.slice(merged.length - RING_CAPACITY) : merged;
      });
    }, FLUSH_INTERVAL_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }, []);

  const filtered = useMemo(
    () => (filter === "all" ? lines : lines.filter((line) => line.service === filter)),
    [lines, filter],
  );

  // When following, snap the viewport to the bottom as new lines arrive.
  useEffect(() => {
    if (follow) setOffset(0);
  }, [follow, filtered.length]);

  useInput((input, key) => {
    if (key.escape || input === "q") {
      onExit();
      return;
    }
    if (input === "f" || input === " ") {
      setFollow((value) => !value);
      return;
    }
    if (input === "c") {
      setLines([]);
      setOffset(0);
      return;
    }
    const svcKey = SERVICE_KEYS.find((entry) => entry.key === input);
    if (svcKey != null) {
      setFilter(svcKey.filter);
      setOffset(0);
      return;
    }
    const scroll = (delta: number) => {
      setFollow(false);
      setOffset((value) => clamp(value + delta, 0, Math.max(0, filtered.length - visibleRows)));
    };
    if (key.upArrow || input === "k") return scroll(1);
    if (key.downArrow || input === "j") return scroll(-1);
    if (key.pageUp) return scroll(visibleRows - 1);
    if (key.pageDown) return scroll(-(visibleRows - 1));
    if (input === "g") return scroll(Number.POSITIVE_INFINITY);
    if (input === "G") {
      setFollow(true);
      setOffset(0);
      return;
    }
  });

  const end = filtered.length - offset;
  const start = Math.max(0, end - visibleRows);
  const window = filtered.slice(start, end);
  const showingAll = filtered.length <= visibleRows;
  const atBottom = offset === 0;

  return (
    <Box flexDirection="column" flexGrow={1}>
      <Box justifyContent="space-between" paddingX={1}>
        <Box gap={2}>
          <Box gap={1}>
            <Text color={color.accent}>{glyph.chevron}</Text>
            <Text bold>Logs</Text>
          </Box>
          <Box gap={1}>
            {SERVICE_KEYS.map((entry) => {
              const active = entry.filter === filter;
              return (
                <Text
                  key={entry.filter}
                  color={active ? color.accent : color.muted}
                  bold={active}
                  inverse={active}
                >{` ${entry.label} `}</Text>
              );
            })}
          </Box>
        </Box>
        <Box gap={2}>
          <Text color={statusColor(status)}>{statusLabel(status, follow)}</Text>
          <Text color={color.muted}>{`${filtered.length}/${lines.length} lines`}</Text>
        </Box>
      </Box>
      <Text color={color.muted}>{"─".repeat(Math.max(20, columns - 2))}</Text>
      <Box flexDirection="column" flexGrow={1} paddingX={1}>
        {window.length === 0 ? (
          <Text color={color.muted}>
            {errorMessage != null
              ? `Could not start docker compose logs: ${errorMessage}`
              : status === "starting"
                ? "Waiting for the first lines from docker compose…"
                : `No lines${filter === "all" ? "" : ` for ${filter}`} yet.`}
          </Text>
        ) : (
          window.map((line) => (
            <Text key={line.id} wrap="truncate-end">
              <Text color={serviceColor(line.service)}>{padService(line.service)}</Text>
              <Text color={color.muted}> │ </Text>
              <Text>{line.text}</Text>
            </Text>
          ))
        )}
      </Box>
      <Box paddingX={1} justifyContent="space-between">
        <Box gap={2}>
          <Hint k="f" label={follow ? "pause" : "follow"} />
          <Hint k="↑↓/jk" label="scroll" />
          <Hint k="g/G" label="top/bottom" />
          <Hint k="1-3/0" label="filter" />
          <Hint k="c" label="clear" />
          <Hint k="Esc" label="back" />
        </Box>
        <Text color={color.faint}>
          {showingAll
            ? "showing all"
            : atBottom
              ? "tail"
              : `−${offset} line${offset === 1 ? "" : "s"}`}
        </Text>
      </Box>
    </Box>
  );
}

function Hint({ k, label }: { k: string; label: string }): ReactNode {
  return (
    <Box gap={1}>
      <Text color={color.accent} bold>{k}</Text>
      <Text color={color.muted}>{label}</Text>
    </Box>
  );
}

function clamp(value: number, min: number, max: number) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function statusLabel(status: "starting" | "live" | "exited" | "error", follow: boolean): string {
  if (status === "starting") return "starting…";
  if (status === "exited") return "stream ended";
  if (status === "error") return "stream error";
  return follow ? "● live" : "❚❚ paused";
}

function statusColor(status: "starting" | "live" | "exited" | "error"): string {
  if (status === "error") return color.danger;
  if (status === "exited") return color.gold;
  return color.accent;
}

function padService(service: string): string {
  const width = 10;
  return service.length >= width ? service.slice(0, width) : service.padEnd(width);
}

const SERVICE_COLORS: Record<string, string> = {
  minecraft: color.accent,
  "admin-rpc": color.cyan,
  web: color.gold,
};

function serviceColor(service: string): string {
  return SERVICE_COLORS[service] ?? color.muted;
}

/**
 * Parse `docker compose logs` line into `{ service, text }`. Compose prefixes
 * each line with the service name, padded to the longest, then ` | `. When
 * the pipe is missing we fall back to "stack" so the line still groups
 * sensibly under "All".
 */
export function parseDockerComposeLine(line: string): { service: string; text: string } {
  const pipe = line.indexOf("|");
  if (pipe < 0) return { service: "stack", text: line };
  const prefix = line.slice(0, pipe).trim();
  const text = line.slice(pipe + 1).replace(/^ /, "");
  if (prefix.length === 0) return { service: "stack", text };
  return { service: prefix, text };
}
