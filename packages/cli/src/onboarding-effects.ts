import path from "node:path";
import { access } from "node:fs/promises";
import { spawn } from "node:child_process";
import {
  appendTaskLine,
  draftToConfig,
  finishDeploy,
  setCheckStatus,
  setTaskStatus,
  type DeployTaskId,
  type OnboardingState,
  type PreflightCheckId,
} from "./onboarding-model.js";
import { registerBeaconAuth } from "./auth.js";
import { composeUpPlanFor } from "./compose-up.js";
import { commandExists, firstLine, run, sleep } from "./exec.js";
import { ensureIngressNetwork, syncIngress } from "./ingress.js";
import { composeArgs, composeOptionsFromEnv, initProject, readProjectEnv } from "./project.js";
import { getProjectStatus } from "./status.js";
import { collectDeployDiagnostics, readAdminClaimUrl } from "./deploy.js";
import { rememberProject } from "./project-registry.js";

/** Pure dispatcher contract: the view layer hands one of these to the effects. */
export type Dispatch = (updater: (state: OnboardingState) => OnboardingState) => void;
export type GetState = () => OnboardingState;

/* ----------------------------------------------------------------------- *
 * Preflight
 * ----------------------------------------------------------------------- */

export async function runPreflight(dispatch: Dispatch): Promise<void> {
  const probes: Array<Promise<void>> = [
    probe(dispatch, "docker-cli", async () => {
      const ok = await commandExists("docker");
      if (!ok) throw new Error("`docker` not found on PATH. Install Docker Engine first.");
      return "docker found";
    }),
    probe(dispatch, "docker-compose", async () => {
      const result = await run("docker", ["compose", "version"], { quiet: true });
      if (result.code !== 0) throw new Error("Docker Compose v2 plugin not available.");
      return firstLine(result.stdout) || "compose v2 ready";
    }),
    probe(dispatch, "docker-daemon", async () => {
      const result = await run("docker", ["info"], { quiet: true });
      if (result.code !== 0) {
        throw new Error(firstLine(result.stderr || result.stdout) || "Docker daemon is not running.");
      }
      return "docker daemon ready";
    }),
  ];
  await Promise.allSettled(probes);
}

async function probe(
  dispatch: Dispatch,
  id: PreflightCheckId,
  fn: () => Promise<string>,
): Promise<void> {
  dispatch((state) => setCheckStatus(state, id, "running"));
  try {
    const detail = await fn();
    dispatch((state) => setCheckStatus(state, id, "ok", detail));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    dispatch((state) => setCheckStatus(state, id, "fail", message));
  }
}

/* ----------------------------------------------------------------------- *
 * Deploy
 * ----------------------------------------------------------------------- */

export async function runDeploy(dispatch: Dispatch, getState: GetState): Promise<void> {
  const state = getState();
  const dir = path.resolve(state.draft.dir);
  const config = draftToConfig(state.draft);

  dispatch((s) => setTaskStatus(s, "scaffold", "running", "Writing compose, .env, .gitignore…"));
  try {
    await initProject({ dir, force: false, ...config });
    await rememberProject(dir, config.instanceName);
    dispatch((s) => setTaskStatus(s, "scaffold", "ok", "files written"));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/already exists/.test(message)) {
      const conflicts = await listConflicts(dir);
      const summary =
        conflicts.length > 0
          ? `These files already exist: ${conflicts.map((file) => path.basename(file)).join(", ")}. Pick an empty directory, or remove these files first.`
          : message;
      return failDeploy(dispatch, getState, "scaffold", new Error(summary));
    }
    return failDeploy(dispatch, getState, "scaffold", err);
  }

  const env = await readProjectEnv(dir).catch(() => new Map<string, string>());
  const composeOptions = composeOptionsFromEnv(env);

  // Register with the Atlas login broker BEFORE pull/up so the credentials are
  // in .env when the containers read it. Non-fatal: if registration fails the
  // server still comes up; sign-in just stays unavailable until the user runs
  // `beacon auth register` and restarts. A throw must not abort the deploy.
  dispatch((s) => setTaskStatus(s, "register", "running", "Registering with the Atlas login broker…"));
  try {
    const registration = await registerBeaconAuth(dir, {});
    switch (registration.status) {
      case "registered":
        dispatch((s) => setTaskStatus(s, "register", "ok", `client_id ${registration.clientId}`));
        break;
      case "already-registered":
        dispatch((s) => setTaskStatus(s, "register", "ok", "already registered"));
        break;
      case "error":
        dispatch((s) => appendTaskLine(s, "register", registration.error));
        dispatch((s) =>
          setTaskStatus(
            s,
            "register",
            "fail",
            "Login will be unavailable until you run `beacon auth register` then `beacon restart`",
          ),
        );
        break;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    dispatch((s) => appendTaskLine(s, "register", message));
    dispatch((s) =>
      setTaskStatus(
        s,
        "register",
        "fail",
        "Login will be unavailable until you run `beacon auth register` then `beacon restart`",
      ),
    );
  }

  if (composeOptions.sharedIngress) await ensureIngressNetwork();

  dispatch((s) => setTaskStatus(s, "pull", "running", "docker compose pull"));
  if (!(await streamCompose(dispatch, "pull", dir, composeArgs(["pull"], composeOptions)))) {
    return failDeploy(dispatch, getState, "pull", new Error("`docker compose pull` failed."));
  }
  dispatch((s) => setTaskStatus(s, "pull", "ok", "images ready"));

  dispatch((s) => setTaskStatus(s, "up", "running", "docker compose up -d"));
  // Fresh installs run the plain full-stack up. On a re-run over an existing
  // beacon, a dashboard-managed minecraft container is excluded from
  // recreation so the up can't revert its applied loadout to .env values.
  const upPlan = await composeUpPlanFor({
    dir,
    composeOptions,
    containerName: env.get("MINECRAFT_CONTAINER"),
  });
  if (upPlan.preservedMinecraft) {
    dispatch((s) =>
      appendTaskLine(s, "up", "minecraft container preserved (Beacon-managed)"),
    );
  }
  for (const upArgs of upPlan.commands) {
    if (!(await streamCompose(dispatch, "up", dir, upArgs))) {
      await appendDeployDiagnostics(dispatch, "up", dir);
      return failDeploy(dispatch, getState, "up", new Error("`docker compose up -d` failed."));
    }
  }
  dispatch((s) => setTaskStatus(s, "up", "ok", "containers started"));

  // Shared ingress: regenerate the Caddyfile from every registered beacon and
  // (re)start the shared Caddy. This is a real deploy step — if it throws (e.g.
  // a legacy per-stack beacon is holding 80/443) the deploy must fail visibly,
  // not show "containers started ✓" while the dashboard stays unreachable.
  if (composeOptions.sharedIngress) {
    dispatch((s) => setTaskStatus(s, "ingress", "running", "docker compose up -d (beacon-ingress)"));
    try {
      const fallbackAcmeEmail = env.get("BEACON_ACME_EMAIL")?.trim() ?? "";
      await syncIngress({ fallbackAcmeEmail });
      dispatch((s) => setTaskStatus(s, "ingress", "ok", "shared Caddy serving this domain"));
    } catch (err) {
      return failDeploy(dispatch, getState, "ingress", err);
    }
  } else {
    dispatch((s) => setTaskStatus(s, "ingress", "skipped", "not a shared-ingress beacon"));
  }

  dispatch((s) => setTaskStatus(s, "health", "running", "Probing services…"));
  const healthy = await waitForHealth(dispatch, dir, 5 * 60_000);
  if (!healthy) {
    await appendDeployDiagnostics(dispatch, "health", dir);
    dispatch((s) => setTaskStatus(s, "health", "fail", "Stack did not become healthy in time."));
    return failDeploy(dispatch, getState, "health", new Error("Beacon did not become ready before the timeout."));
  }
  dispatch((s) => setTaskStatus(s, "health", "ok", "all services healthy"));

  const appUrl = config.appUrl.trim();
  const adminUrl = appUrl.length > 0 ? `${appUrl.replace(/\/+$/, "")}/admin` : "";
  const claimUrl = await readAdminClaimUrl(dir);
  dispatch((s) => finishDeploy(s, true, { appUrl, adminUrl, claimUrl }));
}

function failDeploy(
  dispatch: Dispatch,
  getState: GetState,
  taskId: DeployTaskId,
  err: unknown,
): void {
  const message = err instanceof Error ? err.message : String(err);
  dispatch((s) => setTaskStatus(s, taskId, "fail", message));
  const appUrl = draftToConfig(getState().draft).appUrl;
  dispatch((s) => finishDeploy(s, false, { appUrl, adminUrl: "", claimUrl: null }, message));
}

async function appendDeployDiagnostics(
  dispatch: Dispatch,
  taskId: DeployTaskId,
  dir: string,
): Promise<void> {
  for (const line of await collectDeployDiagnostics(dir)) {
    dispatch((s) => appendTaskLine(s, taskId, line));
  }
}

async function streamCompose(
  dispatch: Dispatch,
  taskId: DeployTaskId,
  cwd: string,
  args: string[],
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const child = spawn("docker", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const onChunk = (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split(/\r?\n/)) {
        if (line.trim().length === 0) continue;
        dispatch((s) => appendTaskLine(s, taskId, line));
      }
    };
    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", onChunk);
    child.on("error", (err) => {
      dispatch((s) => appendTaskLine(s, taskId, err.message));
      resolve(false);
    });
    child.on("close", (code) => resolve((code ?? 1) === 0));
  });
}

async function waitForHealth(dispatch: Dispatch, dir: string, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  let lastDetail = "";
  while (Date.now() - start < timeoutMs) {
    const status = await getProjectStatus(dir);
    const failed = [
      ...status.services.filter((service) => !service.ok).map((service) => `${service.service}: ${service.state}/${service.health}`),
      ...status.probes.filter((probe) => !probe.ok).map((probe) => `${probe.name}: ${probe.detail}`),
    ];
    const detail = failed.length === 0 ? "all green" : failed.join(" · ");
    if (detail !== lastDetail) {
      dispatch((s) => appendTaskLine(s, "health", detail));
      lastDetail = detail;
    }
    if (status.ok) return true;
    await sleep(5_000);
  }
  return false;
}

/* ----------------------------------------------------------------------- *
 * Scaffold conflict detection
 * ----------------------------------------------------------------------- */

const SCAFFOLD_FILES = [
  "docker-compose.yml",
  "docker-compose.release.yml",
  "docker-compose.ingress.yml",
  "tailscale-serve.json",
  "Caddyfile",
  ".env",
] as const;

export async function listConflicts(dir: string): Promise<string[]> {
  const resolved = path.resolve(dir);
  const found: string[] = [];
  await Promise.all(
    SCAFFOLD_FILES.map(async (file) => {
      try {
        await access(path.join(resolved, file));
        found.push(file);
      } catch {
        // Not present: nothing to conflict with.
      }
    }),
  );
  return found;
}
