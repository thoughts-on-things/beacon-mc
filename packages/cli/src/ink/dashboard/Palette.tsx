import { Box, Text, useInput } from "ink";
import TextInput from "ink-text-input";
import { useState } from "react";
import type { ReactNode } from "react";
import { visibleTuiActions, type TuiAction, type TuiChoice } from "../../tui-model.js";
import { color, glyph } from "../theme.js";

export type PaletteProps = {
  onSelect: (choice: TuiChoice) => void;
  onClose: () => void;
};

export function Palette({ onSelect, onClose }: PaletteProps): ReactNode {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const matches = filter(query);

  useInput((_input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.upArrow) {
      setIndex((i) => Math.max(0, i - 1));
      return;
    }
    if (key.downArrow) {
      setIndex((i) => Math.min(matches.length - 1, i + 1));
      return;
    }
    if (key.return) {
      const pick = matches[Math.min(index, matches.length - 1)];
      if (pick != null) onSelect(pick.value);
    }
  });

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={color.muted} paddingX={1}>
      <Box gap={1}>
        <Text color={color.accent}>{glyph.chevron}</Text>
        <TextInput
          value={query}
          placeholder="search actions…"
          focus
          showCursor
          onChange={(next) => {
            setQuery(next);
            setIndex(0);
          }}
        />
      </Box>
      <Text color={color.muted}>{"─".repeat(40)}</Text>
      {matches.length === 0 ? (
        <Text color={color.muted}>No actions match that search.</Text>
      ) : (
        matches.slice(0, 8).map((action, position) => {
          const isSel = position === Math.min(index, matches.length - 1);
          return (
            <Box key={action.value}>
              <Text
                color={isSel ? color.accent : color.muted}
                bold={isSel}
                inverse={isSel}
              >{` ${action.icon}  ${action.label}  ${glyph.bullet}  ${action.command} `}</Text>
            </Box>
          );
        })
      )}
    </Box>
  );
}

function filter(query: string): TuiAction[] {
  const pool = visibleTuiActions().filter((action) => action.value !== "quit");
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return pool;
  return pool.filter((action) =>
    `${action.label} ${action.description} ${action.command} ${action.category}`.toLowerCase().includes(needle),
  );
}
