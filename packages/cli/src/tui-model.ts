export type TuiChoice =
  | "doctor"
  | "up"
  | "pull"
  | "upgrade"
  | "restart"
  | "down"
  | "status"
  | "logs"
  | "open"
  | "admin"
  | "quit";

export type TuiCategory = "deploy" | "observe" | "system";

/**
 * How the dashboard executes an action:
 * - `panel`  : short read-only command; output is captured and shown in an
 *               in-dashboard scrollable panel.
 * - `handoff`: long, streaming, or interactive command; the dashboard yields
 *               the terminal, runs it full-screen, then re-opens.
 * - `browser`: opens a URL; the dashboard stays on the menu with a toast.
 * - `in-app` : rendered as an Ink view inside the dashboard itself (no
 *               terminal handoff, no captured panel). Used for the log viewer.
 */
export type TuiRunKind = "panel" | "handoff" | "browser" | "in-app";

export type TuiAction = {
  key: string;
  value: TuiChoice;
  category: TuiCategory;
  icon: string;
  label: string;
  description: string;
  command: string;
  commandArgs: string[];
  tone: "primary" | "success" | "warning" | "neutral" | "danger";
  runKind: TuiRunKind;
};

export const tuiActions: TuiAction[] = [
  {
    key: "1",
    value: "doctor",
    category: "deploy",
    icon: "✚",
    label: "Check host",
    description: "Validate Docker, compose overlays, and required .env values.",
    command: "beacon doctor",
    commandArgs: ["doctor"],
    tone: "warning",
    runKind: "panel",
  },
  {
    key: "2",
    value: "up",
    category: "deploy",
    icon: "▲",
    label: "Start beacon",
    description: "Pull release images and boot the selected beacon stack.",
    command: "beacon up",
    commandArgs: ["up"],
    tone: "success",
    runKind: "handoff",
  },
  {
    key: "3",
    value: "pull",
    category: "deploy",
    icon: "↓",
    label: "Pull images",
    description: "Fetch the pinned release images without restarting services.",
    command: "beacon pull",
    commandArgs: ["pull"],
    tone: "neutral",
    runKind: "handoff",
  },
  {
    key: "4",
    value: "upgrade",
    category: "deploy",
    icon: "⇡",
    label: "Upgrade beacon",
    description: "Pull the latest release images and recreate changed services.",
    command: "beacon upgrade latest --yes",
    commandArgs: ["upgrade", "latest", "--yes"],
    tone: "warning",
    runKind: "handoff",
  },
  {
    key: "r",
    value: "restart",
    category: "deploy",
    icon: "↻",
    label: "Restart beacon",
    description: "Recreate services to apply .env edits and refreshed compose templates.",
    command: "beacon restart",
    commandArgs: ["restart"],
    tone: "warning",
    runKind: "panel",
  },
  {
    key: "x",
    value: "down",
    category: "deploy",
    icon: "▼",
    label: "Stop beacon",
    description: "Stop and remove the selected beacon containers.",
    command: "beacon down",
    commandArgs: ["down"],
    tone: "danger",
    runKind: "handoff",
  },
  {
    key: "5",
    value: "status",
    category: "observe",
    icon: "◎",
    label: "Status",
    description: "Probe compose state, admin-rpc, web, and Minecraft health.",
    command: "beacon status",
    commandArgs: ["status"],
    tone: "neutral",
    runKind: "panel",
  },
  {
    key: "6",
    value: "logs",
    category: "observe",
    icon: "≣",
    label: "Logs",
    description: "Tail stack logs for debugging first boot and updates.",
    command: "beacon logs --follow",
    commandArgs: ["logs", "--follow"],
    tone: "neutral",
    runKind: "in-app",
  },
  {
    key: "7",
    value: "open",
    category: "observe",
    icon: "⇱",
    label: "Open beacon",
    description: "Open PUBLIC_APP_URL from the project .env in your browser.",
    command: "beacon open",
    commandArgs: ["open"],
    tone: "primary",
    runKind: "browser",
  },
  {
    key: "8",
    value: "admin",
    category: "observe",
    icon: "⚙",
    label: "Beacon admin",
    description: "Open the hosted beacon admin dashboard in your browser.",
    command: "beacon admin",
    commandArgs: ["admin"],
    tone: "primary",
    runKind: "browser",
  },
  {
    key: "q",
    value: "quit",
    category: "system",
    icon: "⏻",
    label: "Quit",
    description: "Leave without running a command.",
    command: "Esc / q",
    commandArgs: [],
    tone: "danger",
    runKind: "panel",
  },
];

/** A dashboard tab groups actions of one category under a heading. */
export type TuiTab = {
  id: Exclude<TuiCategory, "system">;
  label: string;
  blurb: string;
};

export const tuiTabs: TuiTab[] = [
  { id: "deploy", label: "Deploy", blurb: "Validate, update, and control the beacon stack." },
  { id: "observe", label: "Observe", blurb: "Check health and open the web admin." },
];

export function actionForKey(key: string) {
  return tuiActions.find((action) => action.key === key.toLowerCase());
}

export function actionForChoice(choice: TuiChoice) {
  return tuiActions.find((action) => action.value === choice);
}

export function visibleTuiActions() {
  return tuiActions;
}

export function visibleTuiTabs(): TuiTab[] {
  return tuiTabs;
}

/** Actions shown on a given tab, excluding the system-only `quit` entry. */
export function actionsForTab(tab: TuiCategory): TuiAction[] {
  return tuiActions.filter((action) => action.category === tab);
}
