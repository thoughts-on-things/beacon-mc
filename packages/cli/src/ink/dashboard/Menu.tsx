import { Box, Text, useInput } from "ink";
import type { ReactNode } from "react";
import {
  actionForChoice,
  actionsForTab,
  visibleTuiTabs,
  type TuiAction,
  type TuiChoice,
} from "../../tui-model.js";
import { color, glyph } from "../theme.js";
import type { DashboardTab } from "./App.js";

export type MenuProps = {
  activeTab: DashboardTab;
  selected: TuiChoice;
  activeDir: string;
  onSelectTab: (tab: DashboardTab) => void;
  onSelect: (choice: TuiChoice) => void;
  onRun: (choice: TuiChoice) => void;
};

export function Menu(props: MenuProps): ReactNode {
  const list = actionsForTab(props.activeTab);

  // Keep selected within the tab's list; if it leaks (e.g. after tab switch),
  // snap to the first item.
  const valid = list.some((action) => action.value === props.selected) ? props.selected : list[0]?.value;

  useInput((_input, key) => {
    if (list.length === 0) return;
    const currentIndex = list.findIndex((action) => action.value === valid);
    if (key.upArrow) {
      const next = list[(currentIndex - 1 + list.length) % list.length];
      if (next) props.onSelect(next.value);
      return;
    }
    if (key.downArrow) {
      const next = list[(currentIndex + 1) % list.length];
      if (next) props.onSelect(next.value);
      return;
    }
    if (key.return) {
      if (valid != null) props.onRun(valid);
    }
  });

  return (
    <Box flexDirection="column" flexGrow={1}>
      <TabBar activeTab={props.activeTab} />
      <Box gap={2} flexGrow={1}>
        <ActionList list={list} selected={valid} />
        <DetailPanel action={actionForChoice(valid ?? "doctor")} activeDir={props.activeDir} />
      </Box>
    </Box>
  );
}

function TabBar({ activeTab }: { activeTab: DashboardTab }): ReactNode {
  const tabs = visibleTuiTabs();
  return (
    <Box gap={2} paddingBottom={1}>
      {tabs.map((tab) => {
        const isActive = tab.id === activeTab;
        return (
          <Box key={tab.id} gap={1}>
            <Text color={isActive ? color.accent : color.faint} bold={isActive}>
              {isActive ? glyph.dot : glyph.ring}
            </Text>
            <Text color={isActive ? color.fg : color.muted} bold={isActive}>
              {tab.label}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}

function ActionList({
  list,
  selected,
}: {
  list: TuiAction[];
  selected: TuiChoice | undefined;
}): ReactNode {
  return (
    <Box flexDirection="column" width={30}>
      {list.map((action) => {
        const isSel = action.value === selected;
        const arrow = isSel ? glyph.arrowRight : " ";
        const labelColor = isSel ? color.accent : color.fg;
        return (
          <Box key={action.value} gap={1}>
            <Text color={color.accent}>{arrow}</Text>
            <Text color={color.faint}>{action.key.padStart(1)}</Text>
            <Text color={isSel ? color.accent : color.muted}>{action.icon}</Text>
            <Text color={labelColor} bold={isSel}>{action.label}</Text>
          </Box>
        );
      })}
    </Box>
  );
}

function DetailPanel({ action, activeDir }: { action: TuiAction | undefined; activeDir: string }): ReactNode {
  if (action == null) {
    return (
      <Box flexGrow={1}>
        <Text color={color.muted}>Pick an action to see what it does.</Text>
      </Box>
    );
  }
  return (
    <Box flexDirection="column" flexGrow={1} gap={0}>
      <Box gap={1}>
        <Text color={color.accent}>{action.icon}</Text>
        <Text bold>{action.label}</Text>
      </Box>
      <Text color={color.muted} wrap="wrap">{action.description}</Text>
      <Box paddingTop={1}>
        <Text color={color.faint}>$ </Text>
        <Text color={color.cyan}>{`${action.command} --dir ${activeDir}`}</Text>
      </Box>
      <Box paddingTop={1} gap={1}>
        <Text color={color.faint}>shortcut</Text>
        <Text color={color.accent} bold>{action.key.toUpperCase()}</Text>
        <Text color={color.faint}>or</Text>
        <Text color={color.accent} bold>↵</Text>
      </Box>
    </Box>
  );
}
