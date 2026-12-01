import { Box } from "ink";
import { render } from "ink";
import { withAltScreen } from "../alt-screen.js";
import { DashboardApp, type DashboardExit, type DashboardResume } from "./App.js";
import { LogViewer } from "./LogViewer.js";
import { VersionPicker } from "./VersionPicker.js";
import type { BeaconProjectRef } from "../../project-registry.js";

export type { DashboardExit, DashboardResume } from "./App.js";

export async function promptDashboard(
  dir: string,
  projects: BeaconProjectRef[],
  resume: DashboardResume = {},
): Promise<DashboardExit> {
  let exit: DashboardExit = { kind: "quit" };

  const instance = render(
    <DashboardApp
      cwd={dir}
      projects={projects}
      resume={resume}
      onExit={(next) => {
        exit = next;
      }}
    />,
    { exitOnCtrlC: true },
  );

  await instance.waitUntilExit();
  return exit;
}

/**
 * Render the release picker and resolve with the chosen version (or null when
 * cancelled). Rendered without its own alt-screen wrapper so it composes both
 * standalone (`beacon upgrade`) and inside the dashboard's upgrade handoff,
 * which already owns the alternate screen.
 */
export async function promptVersionPicker(current: string | null): Promise<string | null> {
  let chosen: string | null = null;
  let unmount: (() => void) | null = null;
  const instance = render(
    <Box flexDirection="column" paddingX={1}>
      <VersionPicker
        current={current}
        onSelect={(version) => {
          chosen = version;
          unmount?.();
        }}
        onClose={() => unmount?.()}
      />
    </Box>,
    { exitOnCtrlC: true },
  );
  unmount = () => instance.unmount();
  await instance.waitUntilExit();
  return chosen;
}

/**
 * Render the log viewer fullscreen for callers outside the dashboard loop
 * (e.g. `beacon logs` invoked directly). Wraps in the alternate screen
 * buffer so quitting returns the terminal to its prior state.
 */
export async function promptLogViewer(dir: string): Promise<void> {
  await withAltScreen(async () => {
    let unmount: (() => void) | null = null;
    const instance = render(
      <Box flexDirection="column" paddingX={1} paddingY={0}>
        <LogViewer cwd={dir} onExit={() => unmount?.()} />
      </Box>,
      { exitOnCtrlC: true },
    );
    unmount = () => instance.unmount();
    await instance.waitUntilExit();
  });
}
