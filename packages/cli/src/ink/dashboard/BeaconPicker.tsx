import { Box, Text, useInput } from "ink";
import { useState } from "react";
import type { ReactNode } from "react";
import path from "node:path";
import type { BeaconProjectRef } from "../../project-registry.js";
import { color, glyph } from "../theme.js";

export type BeaconPickerProps = {
  projects: BeaconProjectRef[];
  activeDir: string;
  onSelect: (dir: string) => void;
  onClose: () => void;
};

/**
 * Scrollable list of registered beacons. Replaces blind cycling so an operator
 * with more than a couple of hosts can see every beacon and jump straight to
 * one instead of pressing `b` until the right name lands.
 */
export function BeaconPicker({ projects, activeDir, onSelect, onClose }: BeaconPickerProps): ReactNode {
  const activeIndex = Math.max(0, projects.findIndex((project) => project.dir === activeDir));
  const [index, setIndex] = useState(activeIndex);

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
      setIndex((i) => Math.min(projects.length - 1, i + 1));
      return;
    }
    if (key.return) {
      const pick = projects[Math.min(index, projects.length - 1)];
      if (pick != null) onSelect(pick.dir);
    }
  });

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={color.muted} paddingX={1}>
      <Box gap={1}>
        <Text color={color.accent} bold>{glyph.beacon}</Text>
        <Text bold>Switch beacon</Text>
        <Text color={color.faint}>{glyph.bullet}</Text>
        <Text color={color.muted}>{projects.length} registered</Text>
      </Box>
      <Text color={color.muted}>{"─".repeat(40)}</Text>
      {projects.map((project, position) => {
        const isSel = position === Math.min(index, projects.length - 1);
        const marker = project.dir === activeDir ? glyph.beacon : " ";
        return (
          <Box key={project.dir}>
            <Text
              color={isSel ? color.accent : color.muted}
              bold={isSel}
              inverse={isSel}
            >{` ${marker}  ${project.name}  ${glyph.bullet}  ${prettyPath(project.dir)} `}</Text>
          </Box>
        );
      })}
    </Box>
  );
}

function prettyPath(dir: string): string {
  const home = process.env.HOME;
  if (home != null && dir.startsWith(home)) return `~${dir.slice(home.length)}`;
  return path.basename(dir) || dir;
}
