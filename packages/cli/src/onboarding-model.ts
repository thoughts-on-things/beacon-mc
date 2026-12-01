import path from "node:path";
import { defaultInitConfig, LOCAL_APP_URL, type IngressMode } from "./env.js";
import {
  createSetupDraft,
  isFieldActive,
  setupDraftToConfig,
  setupHasErrors,
  setupValue,
  updateSetupValue,
  validateSetup,
  validateSetupField,
  type SetupDraft,
  type SetupFieldId,
} from "./setup-model.js";

/**
 * Linear onboarding phases. The flow always moves forward (Continue) or back
 * one step (Back); never sideways. `failed` is reachable from `deploying`.
 */
export type OnboardingPhase =
  | "preflight"
  | "mode"
  | "essentials"
  | "review"
  | "deploying"
  | "done"
  | "failed";

export const onboardingPhases: readonly OnboardingPhase[] = [
  "preflight",
  "mode",
  "essentials",
  "review",
  "deploying",
  "done",
] as const;

export type PreflightCheckId =
  | "docker-cli"
  | "docker-daemon"
  | "docker-compose";

export type CheckStatus = "pending" | "running" | "ok" | "fail";

export type PreflightCheck = {
  id: PreflightCheckId;
  label: string;
  hint: string;
  status: CheckStatus;
  detail?: string;
};

export type DeployTaskId = "scaffold" | "register" | "pull" | "up" | "ingress" | "health";

export type TaskStatus = "pending" | "running" | "ok" | "fail" | "skipped";

export type DeployTask = {
  id: DeployTaskId;
  label: string;
  description: string;
  status: TaskStatus;
  detail?: string;
  /** Tailing log lines for the active task. */
  lines: string[];
};

export type OnboardingResult = {
  appUrl: string;
  adminUrl: string;
  claimUrl: string | null;
};

export type OnboardingState = {
  phase: OnboardingPhase;
  draft: SetupDraft;
  errors: Partial<Record<SetupFieldId, string>>;
  preflightChecks: PreflightCheck[];
  /** Bumped each time the user requests a re-probe; the runner watches this. */
  preflightAttempt: number;
  deployTasks: DeployTask[];
  /** Bumped to retry from the start of `deploying`. */
  deployAttempt: number;
  /** Last few log lines from the active deploy task, for the status panel. */
  deployLogs: string[];
  showAdvanced: boolean;
  /** Inline banner shown at the bottom of the active panel. */
  message: string;
  /** Sensitive fields remain concealed until explicitly revealed for editing. */
  revealSecret: boolean;
  result: OnboardingResult | null;
  failure: string | null;
  /** Files already present in the project dir that would block scaffolding. */
  conflicts: string[];
};

export type InitOnboardingOptions = Partial<SetupDraft>;

export function initialOnboardingState(overrides: InitOnboardingOptions = {}): OnboardingState {
  const draft = createSetupDraft(overrides);
  return {
    phase: "preflight",
    draft,
    errors: {},
    preflightChecks: defaultPreflightChecks(),
    preflightAttempt: 0,
    deployTasks: defaultDeployTasks(),
    deployAttempt: 0,
    deployLogs: [],
    showAdvanced: false,
    message: "",
    revealSecret: false,
    result: null,
    failure: null,
    conflicts: [],
  };
}

export function defaultPreflightChecks(): PreflightCheck[] {
  return [
    { id: "docker-cli", label: "Docker CLI", hint: "Install Docker Engine before continuing.", status: "pending" },
    { id: "docker-daemon", label: "Docker daemon", hint: "Open Docker Desktop or start dockerd.", status: "pending" },
    { id: "docker-compose", label: "Docker Compose v2", hint: "Install docker-compose-plugin (Compose v2).", status: "pending" },
  ];
}

export function defaultDeployTasks(): DeployTask[] {
  return [
    {
      id: "scaffold",
      label: "Write configuration files",
      description: "compose, .env with generated secrets, .gitignore, README",
      status: "pending",
      lines: [],
    },
    {
      id: "register",
      label: "Register with Atlas",
      description: "Mint login credentials so Minecraft sign-in works",
      status: "pending",
      lines: [],
    },
    {
      id: "pull",
      label: "Pull release images",
      description: "docker compose pull",
      status: "pending",
      lines: [],
    },
    {
      id: "up",
      label: "Start services",
      description: "docker compose up -d",
      status: "pending",
      lines: [],
    },
    {
      id: "ingress",
      label: "Sync shared ingress",
      description: "Register this domain with the shared Caddy and reload",
      status: "pending",
      lines: [],
    },
    {
      id: "health",
      label: "Wait for health",
      description: "Probe admin-rpc, web, and Minecraft until ready",
      status: "pending",
      lines: [],
    },
  ];
}

/* ----------------------------------------------------------------------- *
 * Phase navigation
 * ----------------------------------------------------------------------- */

export type AdvanceResult =
  | { kind: "moved"; state: OnboardingState }
  | { kind: "blocked"; state: OnboardingState; reason: string };

/** Advance to the next phase if the current one is satisfied. */
export function advance(state: OnboardingState): AdvanceResult {
  switch (state.phase) {
    case "preflight": {
      if (!preflightPassed(state)) {
        return blocked(state, "Resolve the failing checks before continuing.");
      }
      return moved({ ...state, phase: "mode", message: "" });
    }
    case "mode":
      return moved({ ...state, phase: "essentials", errors: {}, message: "" });
    case "essentials": {
      const errors = essentialsErrors(state.draft);
      if (setupHasErrors(errors)) {
        return blocked({ ...state, errors }, "Fill in the highlighted fields.");
      }
      return moved({ ...state, phase: "review", errors: {}, message: "" });
    }
    case "review": {
      const errors = validateSetup(state.draft);
      if (setupHasErrors(errors)) {
        return blocked({ ...state, errors }, "Some values still need attention.");
      }
      if (state.conflicts.length > 0) {
        return blocked(state, "The selected directory already has Beacon files. Pick another directory or remove them first.");
      }
      return moved({ ...state, phase: "deploying", message: "", deployLogs: [], deployTasks: defaultDeployTasks() });
    }
    case "deploying":
      // Deploy completion is driven by the runner; the user can't manually advance.
      return blocked(state, "Deployment in progress.");
    case "done":
    case "failed":
      return moved(state);
  }
}

/** Move back one phase if it makes sense. */
export function goBack(state: OnboardingState): OnboardingState {
  switch (state.phase) {
    case "preflight":
      // Preflight is the entry point: nowhere to go back to. The Esc handler
      // upgrades this to a cancel.
      return state;
    case "mode":
      return { ...state, phase: "preflight", message: "" };
    case "essentials":
      return { ...state, phase: "mode", message: "" };
    case "review":
      return { ...state, phase: "essentials", message: "" };
    case "deploying":
      // No going back mid-deploy; the runner ignores this.
      return state;
    case "failed":
      return { ...state, phase: "review", message: "", failure: null };
    case "done":
      return state;
  }
}

/* ----------------------------------------------------------------------- *
 * Field edits
 * ----------------------------------------------------------------------- */

export function editField(state: OnboardingState, field: SetupFieldId, value: string): OnboardingState {
  return {
    ...state,
    draft: updateSetupValue(state.draft, field, value),
    errors: { ...state.errors, [field]: undefined },
    message: "",
  };
}

export function setMode(state: OnboardingState, mode: IngressMode): OnboardingState {
  return {
    ...state,
    draft: updateSetupValue(state.draft, "ingressMode", mode),
    errors: { ...state.errors, ingressMode: undefined },
    message: "",
  };
}

export function toggleAdvanced(state: OnboardingState): OnboardingState {
  return { ...state, showAdvanced: !state.showAdvanced };
}

/* ----------------------------------------------------------------------- *
 * Preflight transitions
 * ----------------------------------------------------------------------- */

export function setCheckStatus(
  state: OnboardingState,
  id: PreflightCheckId,
  status: CheckStatus,
  detail?: string,
): OnboardingState {
  return {
    ...state,
    preflightChecks: state.preflightChecks.map((check) =>
      check.id === id ? { ...check, status, detail } : check,
    ),
  };
}

export function setConflicts(state: OnboardingState, conflicts: string[]): OnboardingState {
  return { ...state, conflicts };
}

export function resetPreflight(state: OnboardingState): OnboardingState {
  return {
    ...state,
    preflightChecks: defaultPreflightChecks(),
    preflightAttempt: state.preflightAttempt + 1,
    message: "",
  };
}

export function preflightPassed(state: OnboardingState): boolean {
  return state.preflightChecks.every((check) => check.status === "ok");
}

export function preflightRunning(state: OnboardingState): boolean {
  return state.preflightChecks.some((check) => check.status === "running" || check.status === "pending");
}

/* ----------------------------------------------------------------------- *
 * Deploy transitions
 * ----------------------------------------------------------------------- */

export function setTaskStatus(
  state: OnboardingState,
  id: DeployTaskId,
  status: TaskStatus,
  detail?: string,
): OnboardingState {
  return {
    ...state,
    deployTasks: state.deployTasks.map((task) =>
      task.id === id ? { ...task, status, detail } : task,
    ),
  };
}

export function appendTaskLine(state: OnboardingState, id: DeployTaskId, line: string): OnboardingState {
  const trimmed = line.trimEnd();
  if (trimmed.length === 0) return state;
  return {
    ...state,
    deployTasks: state.deployTasks.map((task) =>
      task.id === id ? { ...task, lines: capTail(task.lines, trimmed, 60) } : task,
    ),
    deployLogs: capTail(state.deployLogs, trimmed, 8),
  };
}

export function finishDeploy(state: OnboardingState, ok: boolean, result: OnboardingResult, failure?: string): OnboardingState {
  if (ok) {
    return { ...state, phase: "done", result, message: "", failure: null };
  }
  return {
    ...state,
    phase: "failed",
    result,
    message: "",
    failure: failure ?? "Deployment did not finish cleanly.",
  };
}

export function retryDeploy(state: OnboardingState): OnboardingState {
  return {
    ...state,
    phase: "deploying",
    deployTasks: defaultDeployTasks(),
    deployLogs: [],
    deployAttempt: state.deployAttempt + 1,
    message: "",
    failure: null,
  };
}

/* ----------------------------------------------------------------------- *
 * Field categorisation
 * ----------------------------------------------------------------------- */

const ESSENTIAL_FIELDS_BASE: SetupFieldId[] = [
  "dir",
  "instanceName",
  "appUrl",
  "adminUsername",
  "mcPort",
  "mcImage",
  "mcVersion",
];
const ESSENTIAL_FIELDS_TAILSCALE: SetupFieldId[] = ["tailscaleAuthKey", "tailscaleHostname"];
const ESSENTIAL_FIELDS_CUSTOM: SetupFieldId[] = ["acmeEmail"];
const ADVANCED_FIELDS: SetupFieldId[] = [
  "beaconVersion",
  "memory",
  "publicHost",
  "timezone",
  "motd",
  "maxPlayers",
  "difficulty",
  "gameMode",
];

export function essentialFields(draft: SetupDraft): SetupFieldId[] {
  const base = [...ESSENTIAL_FIELDS_BASE];
  if (draft.ingressMode === "custom") base.push(...ESSENTIAL_FIELDS_CUSTOM);
  else if (draft.ingressMode === "tailscale") base.push(...ESSENTIAL_FIELDS_TAILSCALE);
  // Local mode adds no ingress credentials; isFieldActive also drops appUrl.
  return base.filter((field) => isFieldActive(draft, field));
}

export function advancedFields(): SetupFieldId[] {
  return [...ADVANCED_FIELDS];
}

export function essentialsErrors(draft: SetupDraft): Partial<Record<SetupFieldId, string>> {
  return Object.fromEntries(
    essentialFields(draft)
      .map((field) => [field, validateSetupField(draft, field)] as const)
      .filter(([, error]) => error != null),
  ) as Partial<Record<SetupFieldId, string>>;
}

/* ----------------------------------------------------------------------- *
 * Helpers
 * ----------------------------------------------------------------------- */

export function draftToConfig(draft: SetupDraft) {
  return setupDraftToConfig(draft);
}

export function resolveDir(draft: SetupDraft): string {
  return path.resolve(draft.dir || defaultInitConfig().appUrl);
}

export function summaryRows(draft: SetupDraft): Array<[string, string]> {
  return summarySections(draft).flatMap((section) => section.rows);
}

export function summarySections(draft: SetupDraft): Array<{ title: string; rows: Array<[string, string]> }> {
  const custom = draft.ingressMode === "custom";
  const local = draft.ingressMode === "local";
  const ingressLabel = custom
    ? "Custom domain (shared Caddy + Let's Encrypt / ZeroSSL)"
    : local
      ? "Local (this machine only, http://localhost)"
      : "Tailscale Serve / Funnel";
  const webRows: Array<[string, string]> = [
    ["Ingress", ingressLabel],
    ["URL", local ? LOCAL_APP_URL : draft.appUrl],
    ["Admin", draft.adminUsername],
  ];
  if (custom) {
    webRows.push(["Domain", new URL(draft.appUrl).hostname || "(needs a valid https URL)"]);
    webRows.push(["ACME email", draft.acmeEmail || "missing"]);
  } else if (!local) {
    webRows.push(["Tailscale key", draft.tailscaleAuthKey.length > 0 ? "•••••••• provided" : "missing"]);
    webRows.push(["Tailscale host", draft.tailscaleHostname]);
  }
  return [
    {
      title: "Project",
      rows: [
        ["Directory", draft.dir],
        ["Beacon", draft.instanceName],
        ["Release", draft.beaconVersion],
      ],
    },
    {
      title: "Web + Auth",
      rows: webRows,
    },
    {
      title: "Minecraft",
      rows: [
        ["Image", draft.mcImage],
        ["Version", draft.mcVersion],
        ["Port", draft.mcPort],
        ["Memory", draft.memory],
        ["MOTD", draft.motd],
        ["Max players", draft.maxPlayers],
        ["Difficulty", draft.difficulty],
        ["Game mode", draft.gameMode],
        ["Timezone", draft.timezone],
      ],
    },
  ];
}

export function fieldValue(state: OnboardingState, field: SetupFieldId): string {
  return setupValue(state.draft, field);
}

function moved(state: OnboardingState): AdvanceResult {
  return { kind: "moved", state };
}

function blocked(state: OnboardingState, reason: string): AdvanceResult {
  return { kind: "blocked", state: { ...state, message: reason }, reason };
}

function capTail<T>(arr: readonly T[], item: T, max: number): T[] {
  const next = [...arr, item];
  return next.length > max ? next.slice(next.length - max) : next;
}
