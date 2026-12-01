import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { ansi, clearScreen, frame } from "./ansi.js";
import { withAltScreen } from "./ink/alt-screen.js";
import { actionForChoice, actionForKey, visibleTuiActions, type TuiAction, type TuiChoice } from "./tui-model.js";
import { runPanelCommand } from "./tui-runner.js";
import type { DashboardResume, DashboardExit, DashboardTab } from "./ink/dashboard/App.js";
import { listKnownProjects, type BeaconProjectRef } from "./project-registry.js";

export type { TuiChoice } from "./tui-model.js";

/** Executes a chosen action; injected by the CLI so the TUI stays decoupled. */
export type RunChoice = (choice: Exclude<TuiChoice, "quit">, dir: string) => Promise<number>;

/**
 * Run the Beacon TUI.
 *
 * This is the configured-project maintenance dashboard. First-run onboarding
 * is routed by `cli.ts` before this loop starts. The dashboard yields a choice,
 * this code runs it
 * (capturing output for `panel` actions, handing the terminal over for
 * `handoff` actions), then re-opens the dashboard with the result.
 */
export async function runBeaconTui(dir: string, runChoice: RunChoice): Promise<number> {
  const projects = await listKnownProjects([dir]);
  const wantsPlain = process.env.BEACON_TUI === "plain";
  if (wantsPlain || !input.isTTY || !output.isTTY) {
    return runPlainTui(dir, runChoice, projects);
  }
  return withAltScreen(() => runDashboardLoop(dir, runChoice, projects));
}

async function runDashboardLoop(dir: string, runChoice: RunChoice, projects: BeaconProjectRef[]): Promise<number> {
  // Loaded lazily so an Ink import failure degrades to the plain menu.
  let promptDashboard: (dir: string, projects: BeaconProjectRef[], resume?: DashboardResume) => Promise<DashboardExit>;
  try {
    ({ promptDashboard } = await import("./ink/dashboard/run.js"));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`${ansi.yellow("Beacon dashboard unavailable:")} ${message}`);
    console.error(ansi.dim("Falling back to the plain terminal menu."));
    return runPlainTui(dir, runChoice, projects);
  }

  let resume: DashboardResume = {};
  while (true) {
    let exit: DashboardExit;
    try {
      exit = await promptDashboard(dir, projects, resume);
    } catch (err) {
      // A runtime Ink/terminal failure drops us to the plain menu rather than
      // crashing the CLI.
      const message = err instanceof Error ? err.message : String(err);
      console.error(`${ansi.yellow("Beacon dashboard error:")} ${message}`);
      console.error(ansi.dim("Falling back to the plain terminal menu."));
      return runPlainTui(dir, runChoice, projects);
    }
    if (exit.kind === "quit") return 0;

    const action = actionForChoice(exit.choice);
    if (action == null || exit.choice === "quit") return 0;
    const choice: Exclude<TuiChoice, "quit"> = exit.choice;

    if (action.runKind === "handoff") {
      // Alt-screen is still active, so the handoff output is confined to it
      // and disappears on quit. Clear the dashboard frame first so the
      // streamed output starts at the top.
      clearScreen();
      console.log(`${ansi.green("›")} ${ansi.bold(action.label)} ${ansi.dim(`(${action.command})`)}\n`);
      await runChoice(choice, exit.dir);
      await promptReturn();
      resume = { activeDir: exit.dir, activeTab: tabOf(action), selected: choice };
      continue;
    }

    // panel + browser: capture output and re-open the dashboard showing it.
    const command = `${action.command} --dir ${exit.dir}`;
    const capture = await runPanelCommand(command, () => runChoice(choice, exit.dir));
    resume = {
      activeDir: exit.dir,
      activeTab: tabOf(action),
      selected: choice,
      output: {
        choice,
        label: action.label,
        command,
        lines: capture.lines,
        code: capture.code,
        durationMs: capture.durationMs,
      },
    };
  }
}

function tabOf(action: TuiAction): DashboardTab {
  return action.category === "system" ? "deploy" : action.category;
}

async function promptReturn(): Promise<void> {
  if (!input.isTTY || !output.isTTY) return;
  const rl = createInterface({ input, output });
  await rl.question(ansi.dim("\n  ↵  press Enter to return to Beacon "));
  rl.close();
}

/* ----------------------------------------------------------------------- *
 * Plain fallback: readline menu loop for `BEACON_TUI=plain` or no Rezi
 * ----------------------------------------------------------------------- */

async function runPlainTui(dir: string, runChoice: RunChoice, projects: BeaconProjectRef[]): Promise<number> {
  if (!input.isTTY || !output.isTTY) return 0;
  let activeDir = projects.some((project) => project.dir === dir) ? dir : projects[0]?.dir ?? dir;

  while (true) {
    const choice = await promptPlainChoice(activeDir, projects);
    if (choice === "quit") return 0;
    if (choice === "switch") {
      activeDir = await promptBeaconSwitch(activeDir, projects);
      continue;
    }
    console.log(`${ansi.green("›")} running ${ansi.bold(choice)}\n`);
    await runChoice(choice, activeDir);
    await promptReturn();
  }
}

async function promptPlainChoice(dir: string, projects: BeaconProjectRef[]): Promise<TuiChoice | "switch"> {
  const actions = visibleTuiActions();
  const activeIndex = Math.max(0, projects.findIndex((project) => project.dir === dir));
  const active = projects[activeIndex];

  clearScreen();
  console.log(
    frame("Beacon control room", [
      ansi.bold("Deploy and operate hosted Beacon Minecraft servers."),
      ansi.dim(`Active beacon: ${active?.name ?? pathBasename(dir)} (${activeIndex + 1}/${Math.max(1, projects.length)})`),
      ansi.dim(`Project directory: ${dir}`),
      "",
      ...(projects.length > 1 ? [`${ansi.cyan(" b")}  Switch beacon  ${ansi.dim("Pick from the registered beacons.")}`] : []),
      ...actions.map(
        (action) => `${ansi.cyan(action.key.padStart(2))}  ${action.label}  ${ansi.dim(action.description)}`,
      ),
    ]),
  );
  console.log("");

  const rl = createInterface({ input, output });
  const answer = (await rl.question(`${ansi.green("beacon")} ${ansi.dim("›")} `)).trim().toLowerCase();
  rl.close();

  if (answer === "b" && projects.length > 1) return "switch";
  const action = actionForKey(answer);
  if (!action) return "quit";
  return action.value;
}

async function promptBeaconSwitch(current: string, projects: BeaconProjectRef[]): Promise<string> {
  if (projects.length < 2) return current;
  const activeIndex = Math.max(0, projects.findIndex((project) => project.dir === current));

  clearScreen();
  console.log(
    frame("Switch beacon", [
      ansi.dim("Enter a number to switch, or blank to keep the current beacon."),
      "",
      ...projects.map((project, i) => {
        const marker = project.dir === current ? ansi.green("✦") : " ";
        const num = ansi.cyan(String(i + 1).padStart(2));
        return `${num} ${marker} ${ansi.bold(project.name)}  ${ansi.dim(project.dir)}`;
      }),
    ]),
  );
  console.log("");

  const rl = createInterface({ input, output });
  const answer = (await rl.question(`${ansi.green("beacon")} ${ansi.dim("›")} `)).trim();
  rl.close();

  const pick = Number(answer);
  if (Number.isInteger(pick) && pick >= 1 && pick <= projects.length) {
    return projects[pick - 1]!.dir;
  }
  return projects[activeIndex]?.dir ?? current;
}

function pathBasename(value: string): string {
  return value.split(/[\\/]/).filter(Boolean).at(-1) ?? value;
}
