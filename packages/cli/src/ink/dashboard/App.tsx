import { Box, Text, useApp, useInput, useWindowSize } from "ink";
import { useEffect, useReducer, useRef } from "react";
import type { ReactNode } from "react";
import path from "node:path";
import {
  actionForChoice,
  actionForKey,
  actionsForTab,
  visibleTuiTabs,
  type TuiCategory,
  type TuiChoice,
} from "../../tui-model.js";
import { probeBeaconHealth, UNKNOWN_HEALTH, type BeaconHealth, type HealthLevel } from "../../tui-status.js";
import type { BeaconProjectRef } from "../../project-registry.js";
import { Hint } from "../Layout.js";
import { color, glyph } from "../theme.js";
import { BeaconPicker } from "./BeaconPicker.js";
import { LogViewer } from "./LogViewer.js";
import { Menu } from "./Menu.js";
import { OutputPanel } from "./OutputPanel.js";
import { Palette } from "./Palette.js";

export type DashboardMode = "menu" | "output" | "palette" | "picker" | "logs";
export type DashboardTab = Exclude<TuiCategory, "system">;

export type OutputView = {
  choice: TuiChoice;
  label: string;
  command: string;
  lines: string[];
  code: number;
  durationMs: number;
};

export type DashboardExit =
  | { kind: "quit" }
  | { kind: "run"; choice: TuiChoice; dir: string };

export type DashboardResume = {
  activeDir?: string;
  activeTab?: DashboardTab;
  selected?: TuiChoice;
  output?: OutputView;
};

type State = {
  mode: DashboardMode;
  activeTab: DashboardTab;
  selected: TuiChoice;
  activeDir: string;
  health: BeaconHealth;
  output: OutputView | null;
};

type Action =
  | { kind: "setTab"; tab: DashboardTab }
  | { kind: "setSelected"; choice: TuiChoice }
  | { kind: "setActiveDir"; dir: string }
  | { kind: "setHealth"; health: BeaconHealth }
  | { kind: "setMode"; mode: DashboardMode }
  | { kind: "exitOutput" };

function reducer(state: State, action: Action): State {
  switch (action.kind) {
    case "setTab": {
      if (state.activeTab === action.tab) return state;
      const first = actionsForTab(action.tab)[0]?.value ?? state.selected;
      return { ...state, activeTab: action.tab, selected: first };
    }
    case "setSelected":
      if (state.selected === action.choice) return state;
      return { ...state, selected: action.choice };
    case "setActiveDir":
      if (state.activeDir === action.dir) return state;
      return { ...state, activeDir: action.dir, health: UNKNOWN_HEALTH };
    case "setHealth":
      return { ...state, health: action.health };
    case "setMode":
      return { ...state, mode: action.mode };
    case "exitOutput":
      return { ...state, mode: "menu", output: null };
  }
}

export type AppProps = {
  cwd: string;
  projects: BeaconProjectRef[];
  resume: DashboardResume;
  onExit: (exit: DashboardExit) => void;
};

export function DashboardApp({ cwd, projects, resume, onExit }: AppProps): ReactNode {
  const tabs = visibleTuiTabs();
  const projectList = projects.length > 0 ? projects : [{ dir: cwd, name: path.basename(cwd) || cwd }];
  const initialDir = resume.activeDir ?? cwd;
  const initialTab: DashboardTab = resume.activeTab ?? tabs[0]?.id ?? "deploy";
  const initialSelected: TuiChoice =
    resume.selected ?? actionsForTab(initialTab)[0]?.value ?? "doctor";

  const [state, dispatch] = useReducer(reducer, undefined, (): State => ({
    mode: resume.output != null ? "output" : "menu",
    activeTab: initialTab,
    selected: initialSelected,
    activeDir: projectList.some((project) => project.dir === initialDir) ? initialDir : projectList[0]!.dir,
    health: UNKNOWN_HEALTH,
    output: resume.output ?? null,
  }));

  const stateRef = useRef(state);
  stateRef.current = state;
  const { exit } = useApp();

  const finish = (next: DashboardExit) => {
    onExit(next);
    exit();
  };

  // Health polling — bare minimum, the dashboard's chips are best-effort.
  useEffect(() => {
    let cancelled = false;
    const tick = () => {
      probeBeaconHealth(state.activeDir)
        .then((health) => {
          if (!cancelled) dispatch({ kind: "setHealth", health });
        })
        .catch(() => undefined);
    };
    tick();
    const timer = setInterval(tick, 4000);
    timer.unref?.();
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [state.activeDir]);

  // Either run the action immediately (handoff/panel/browser exit the
  // dashboard) or swap into an in-app view without unmounting Ink.
  const runChoice = (choice: TuiChoice) => {
    if (choice === "quit") {
      finish({ kind: "quit" });
      return;
    }
    const action = actionForChoice(choice);
    if (action?.runKind === "in-app") {
      if (action.value === "logs") {
        dispatch({ kind: "setMode", mode: "logs" });
        return;
      }
    }
    finish({ kind: "run", choice, dir: stateRef.current.activeDir });
  };

  useInput((input, key) => {
    if (stateRef.current.mode === "palette") return; // palette owns input
    if (stateRef.current.mode === "picker") return; // beacon picker owns input
    if (stateRef.current.mode === "logs") return; // LogViewer owns input

    if (key.escape) {
      if (stateRef.current.mode === "menu") {
        finish({ kind: "quit" });
        return;
      }
      dispatch({ kind: "exitOutput" });
      return;
    }

    if (input === "/" && stateRef.current.mode === "menu") {
      dispatch({ kind: "setMode", mode: "palette" });
      return;
    }

    if (stateRef.current.mode === "menu") {
      if (input === "b" && projectList.length > 1) {
        dispatch({ kind: "setMode", mode: "picker" });
        return;
      }
      if (key.leftArrow) {
        const list = visibleTuiTabs();
        const i = list.findIndex((tab) => tab.id === stateRef.current.activeTab);
        const next = list[(i - 1 + list.length) % list.length];
        if (next) dispatch({ kind: "setTab", tab: next.id });
        return;
      }
      if (key.rightArrow) {
        const list = visibleTuiTabs();
        const i = list.findIndex((tab) => tab.id === stateRef.current.activeTab);
        const next = list[(i + 1) % list.length];
        if (next) dispatch({ kind: "setTab", tab: next.id });
        return;
      }
      const action = actionForKey(input);
      if (action != null) {
        runChoice(action.value);
        return;
      }
    }

    if (stateRef.current.mode === "output") {
      if (input === "r" && stateRef.current.output != null) {
        runChoice(stateRef.current.output.choice);
      }
    }
  });

  return (
    <Box flexDirection="column" paddingX={1}>
      <Header cwd={state.activeDir} projects={projectList} health={state.health} />
      <Box flexGrow={1} flexDirection="column" paddingY={1}>
        {state.mode === "output" && state.output != null ? (
          <OutputPanel output={state.output} />
        ) : state.mode === "palette" ? (
          <Palette
            onSelect={(choice) => runChoice(choice)}
            onClose={() => dispatch({ kind: "setMode", mode: "menu" })}
          />
        ) : state.mode === "picker" ? (
          <BeaconPicker
            projects={projectList}
            activeDir={state.activeDir}
            onSelect={(dir) => {
              dispatch({ kind: "setActiveDir", dir });
              dispatch({ kind: "setMode", mode: "menu" });
            }}
            onClose={() => dispatch({ kind: "setMode", mode: "menu" })}
          />
        ) : state.mode === "logs" ? (
          <LogViewer cwd={state.activeDir} onExit={() => dispatch({ kind: "setMode", mode: "menu" })} />
        ) : (
          <Menu
            activeTab={state.activeTab}
            selected={state.selected}
            activeDir={state.activeDir}
            onSelectTab={(tab) => dispatch({ kind: "setTab", tab })}
            onSelect={(choice) => dispatch({ kind: "setSelected", choice })}
            onRun={(choice) => runChoice(choice)}
          />
        )}
      </Box>
      {state.mode !== "logs" && <Footer mode={state.mode} projects={projectList} />}
    </Box>
  );
}

function Header({ cwd, projects, health }: { cwd: string; projects: BeaconProjectRef[]; health: BeaconHealth }): ReactNode {
  const { columns } = useWindowSize();
  const width = Math.max(20, columns - 2);
  const activeIndex = Math.max(0, projects.findIndex((project) => project.dir === cwd));
  const activeProject = projects[activeIndex];
  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between">
        <Box gap={1}>
          <Text color={color.accent} bold>{glyph.beacon}</Text>
          <Text bold>Beacon</Text>
          <Text color={color.faint}>{glyph.chevron}</Text>
          <Text color={color.muted}>{activeProject?.name ?? "control room"}</Text>
          {projects.length > 1 && (
            <>
              <Text color={color.faint}>{glyph.bullet}</Text>
              <Text color={color.gold}>{activeIndex + 1}/{projects.length}</Text>
            </>
          )}
          <Text color={color.faint}>{glyph.bullet}</Text>
          <Text color={color.faint}>{prettyPath(cwd)}</Text>
        </Box>
        <HealthChips health={health} />
      </Box>
      <Text color={color.faint}>{"─".repeat(width)}</Text>
    </Box>
  );
}

function prettyPath(cwd: string): string {
  const home = process.env.HOME;
  if (home != null && cwd.startsWith(home)) return `~${cwd.slice(home.length)}`;
  return path.basename(cwd);
}

function HealthChips({ health }: { health: BeaconHealth }): ReactNode {
  if (!health.isProject) {
    return (
      <Box gap={1}>
        <Text color={color.faint}>{glyph.ring}</Text>
        <Text color={color.muted}>no beacon project in this directory</Text>
      </Box>
    );
  }
  return (
    <Box gap={2}>
      <Chip label="Stack" level={health.stack} />
      <Chip label="MC" level={health.minecraft} />
      <Chip label="RPC" level={health.rpc} />
      <Chip label="Web" level={health.web} />
    </Box>
  );
}

function Chip({ label, level }: { label: string; level: HealthLevel }): ReactNode {
  const dotColor =
    level === "online" ? color.accent : level === "offline" ? color.danger : level === "away" ? color.gold : color.faint;
  return (
    <Box gap={1}>
      <Text color={dotColor}>●</Text>
      <Text color={color.muted}>{label}</Text>
    </Box>
  );
}

function Footer({ mode, projects }: { mode: DashboardMode; projects: BeaconProjectRef[] }): ReactNode {
  if (mode === "output") {
    return (
      <Box gap={2}>
        <Hint keys="r" label="re-run" />
        <Hint keys="Esc" label="back" />
      </Box>
    );
  }
  if (mode === "palette") {
    return (
      <Box gap={2}>
        <Hint keys="↑↓" label="move" />
        <Hint keys="↵" label="run" />
        <Hint keys="Esc" label="close" />
      </Box>
    );
  }
  if (mode === "picker") {
    return (
      <Box gap={2}>
        <Hint keys="↑↓" label="move" />
        <Hint keys="↵" label="switch" />
        <Hint keys="Esc" label="close" />
      </Box>
    );
  }
  return (
    <Box gap={2}>
      <Hint keys="↵" label="run" />
      <Hint keys="↑↓" label="select" />
      <Hint keys="←→" label="tabs" />
      {projects.length > 1 && <Hint keys="b" label="beacon" />}
      <Hint keys="/" label="search" />
      <Hint keys="q" label="quit" />
    </Box>
  );
}
