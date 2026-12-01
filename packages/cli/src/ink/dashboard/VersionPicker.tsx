import { Box, Text, useInput, useWindowSize } from "ink";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { defaultRelease, fetchReleases, type Release } from "../../releases.js";
import { cliVersion, compareVersions } from "../../version.js";
import { color, glyph } from "../theme.js";

export type VersionPickerProps = {
  /** Currently pinned BEACON_VERSION, highlighted in the list. */
  current: string | null;
  onSelect: (version: string) => void;
  onClose: () => void;
};

type LoadState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; releases: Release[]; index: number };

/**
 * Compute the slice of a list to show so a `visibleCount`-tall window keeps the
 * selected index on screen. Returns `[start, end)` clamped to `[0, total]`. The
 * window only slides once the selection passes the bottom edge, so the top of a
 * short list never scrolls away unnecessarily.
 */
export function releaseWindow(
  total: number,
  index: number,
  visibleCount: number,
): { start: number; end: number } {
  const size = Math.max(1, Math.min(visibleCount, total));
  const start =
    index < size ? 0 : Math.min(index - size + 1, Math.max(0, total - size));
  return { start, end: Math.min(total, start + size) };
}

/**
 * Fullscreen release picker for `beacon upgrade`. Fetches published releases,
 * pre-selects the newest stable one, and hands the chosen version back. The
 * newest release of the running CLI line is marked so an operator can tell what
 * "upgrade" actually moves them to.
 */
export function VersionPicker({ current, onSelect, onClose }: VersionPickerProps): ReactNode {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const { rows } = useWindowSize();
  // Window the list to the terminal height so a long release history doesn't
  // push the header (and the selection) off the top on short terminals. The
  // reserved rows account for the title, both dividers, the key hints, the
  // footer note, the round border, and the two "N more" indicators.
  const visibleCount = Math.max(3, rows - 9);

  useEffect(() => {
    let cancelled = false;
    fetchReleases()
      .then((releases) => {
        if (cancelled) return;
        if (releases.length === 0) {
          setState({ kind: "error", message: "No published releases found." });
          return;
        }
        const preferred = defaultRelease(releases);
        const index = Math.max(0, releases.findIndex((r) => r.version === preferred?.version));
        setState({ kind: "ready", releases, index });
      })
      .catch((err) => {
        if (!cancelled) setState({ kind: "error", message: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useInput((_input, key) => {
    if (key.escape || (key.return && state.kind !== "ready")) {
      onClose();
      return;
    }
    if (state.kind !== "ready") return;
    if (key.upArrow) {
      setState({ ...state, index: Math.max(0, state.index - 1) });
      return;
    }
    if (key.downArrow) {
      setState({ ...state, index: Math.min(state.releases.length - 1, state.index + 1) });
      return;
    }
    if (key.return) {
      const pick = state.releases[state.index];
      if (pick != null) onSelect(pick.version);
    }
  });

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={color.muted} paddingX={1}>
      <Box gap={1}>
        <Text color={color.accent} bold>{glyph.beacon}</Text>
        <Text bold>Upgrade Beacon</Text>
        <Text color={color.faint}>{glyph.bullet}</Text>
        <Text color={color.muted}>pick a release</Text>
      </Box>
      <Text color={color.muted}>{"─".repeat(48)}</Text>
      {state.kind === "loading" ? (
        <Text color={color.muted}>Fetching releases…</Text>
      ) : state.kind === "error" ? (
        <Box flexDirection="column">
          <Text color={color.danger}>Couldn't load releases: {state.message}</Text>
          <Text color={color.faint}>Press Esc to cancel.</Text>
        </Box>
      ) : (
        (() => {
          const total = state.releases.length;
          const { start: windowStart, end: windowEnd } = releaseWindow(
            total,
            state.index,
            visibleCount,
          );
          return (
            <>
              {windowStart > 0 ? (
                <Text color={color.faint}>{`    ↑ ${windowStart} more`}</Text>
              ) : null}
              {state.releases.slice(windowStart, windowEnd).map((release, offset) => {
                const position = windowStart + offset;
                const isSel = position === state.index;
                const isCurrent =
                  current != null && compareVersions(release.version, current) === 0;
                const tags = [
                  isCurrent ? "current" : null,
                  release.prerelease ? "pre-release" : null,
                ].filter(Boolean);
                return (
                  <Box key={release.tag} justifyContent="space-between">
                    <Text color={isSel ? color.accent : color.muted} bold={isSel} inverse={isSel}>
                      {` ${isSel ? glyph.chevron : " "}  ${release.version}  ${release.name !== release.tag ? release.name : ""} `}
                    </Text>
                    {tags.length > 0 && <Text color={color.faint}>{tags.join(" · ")}</Text>}
                  </Box>
                );
              })}
              {windowEnd < total ? (
                <Text color={color.faint}>{`    ↓ ${total - windowEnd} more`}</Text>
              ) : null}
            </>
          );
        })()
      )}
      <Text color={color.muted}>{"─".repeat(48)}</Text>
      <Box gap={2}>
        <Text color={color.faint}>↑↓ move</Text>
        <Text color={color.faint}>↵ upgrade</Text>
        <Text color={color.faint}>Esc cancel</Text>
      </Box>
      <Text color={color.faint}>Running {cliVersion()}. Selecting a version updates the CLI and the stack.</Text>
    </Box>
  );
}
