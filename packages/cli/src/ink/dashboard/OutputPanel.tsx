import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { color, glyph } from "../theme.js";
import type { OutputView } from "./App.js";

export function OutputPanel({ output }: { output: OutputView }): ReactNode {
  const ok = output.code === 0;
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={color.muted} paddingX={1} flexGrow={1}>
      <Box gap={1}>
        <Text color={ok ? color.accent : color.danger} bold>{ok ? glyph.check : glyph.cross}</Text>
        <Text bold>{output.label}</Text>
        <Box flexGrow={1} />
        <Text color={ok ? color.accent : color.danger}>{ok ? "exit 0" : `exit ${output.code}`}</Text>
        <Text color={color.muted}>{`${(output.durationMs / 1000).toFixed(1)}s`}</Text>
      </Box>
      <Text color={color.cyan}>{`$ ${output.command}`}</Text>
      <Text color={color.muted}>{"─".repeat(40)}</Text>
      {output.lines.map((line, index) => (
        <Text key={`out-${index}`}>{line.length > 0 ? line : " "}</Text>
      ))}
    </Box>
  );
}
