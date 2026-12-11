import os from "node:os";
import path from "node:path";
import { Command, CommanderError } from "commander";
import { ansi, frame, setColorEnabled } from "./ansi.js";
import { composeUpPreservingMinecraft, listComposeServices } from "./compose-up.js";
import { deployBeacon, fleetMemoryWarning, planPullServices, shouldSyncSharedIngress } from "./deploy.js";
import { beaconFootprintMiB } from "./memory.js";
import { type IngressMode, type McDifficulty, type McGameMode } from "./env.js";
import { startUpgradeReporter } from "./upgrade-status.js";
import { firewall } from "./firewall.js";
import { nukeBeacon } from "./nuke.js";
import { moveProject } from "./move.js";
import { commandExists, run } from "./exec.js";
import {
  ensureIngressNetwork,
  getIngressStatus,
  ingressDir,
  migrateToSharedIngress,
  otherCustomDomainBeacons,
  syncIngress,
} from "./ingress.js";
import {
  beaconAuthRegister,
  beaconAuthRotateSecret,
  beaconAuthStatus,
  beaconAuthSync,
  registerBeaconAuth,
} from "./auth.js";
import {
  composeArgs,
  composeOptionsFromEnv,
  initProject,
  inspectProject,
  projectComposeOptions,
  projectTemplateDrift,
  readProjectEnv,
  restoreProjectTemplates,
  snapshotProjectTemplates,
  syncProjectTemplates,
  writeProjectEnvValue,
} from "./project.js";
import { runOnboarding } from "./ink/onboarding/run.js";
import { deriveInstanceName, normalizeInstanceName, resolveUniqueInstanceName } from "./instance.js";
import { createSetupDraft, defaultProjectDir, setupDraftToConfig, validateSetup, type SetupDraft } from "./setup-model.js";
import { isPortAvailable } from "./ports.js";
import { listKnownProjects, rememberProject, usedInstanceNames } from "./project-registry.js";
import { printProjectStatus } from "./status.js";
import { runBeaconTui, type TuiChoice } from "./tui.js";
import { actionForChoice } from "./tui-model.js";
import { cliVersion, defaultBeaconVersion, isConcreteVersion, isReleaseBuild, normalizeVersion } from "./version.js";
import { defaultRelease, fetchReleases } from "./releases.js";
import {
  hostCliUpdateStatusMessage,
  reExecUpgrade,
  selfUpdateCli,
  shouldSelfUpdate,
  updateHostCli,
} from "./self-update.js";
import { checkUpgradeResources } from "@beacon/shared/host-resources";
import { hostBusyReason } from "@beacon/shared/upgrade-helper";
import { runningUpgradeHelperHold } from "./upgrade-lock.js";
import { pruneBeaconImages } from "./prune.js";
import { registerConfigCommands } from "./config-command.js";
import { RECOMMENDED_MINECRAFT_IMAGE, RECOMMENDED_MINECRAFT_VERSION } from "./minecraft-runtime.js";

type CommonOptions = {
  dir?: string;
  noColor?: boolean;
};

type CreateOptions = CommonOptions & {
  admin?: string;
  acmeEmail?: string;
  appUrl?: string;
  beaconVersion?: string;
  force?: boolean;
  instance?: string;
  memory?: string;
  mcPort?: string;
  mode?: string;
  noInput?: boolean;
  publicHost?: string;
  tailscaleAuthKey?: string;
  tailscaleHostname?: string;
  timezone?: string;
  mcImage?: string;
  yes?: boolean;
  mcVersion?: string;
  motd?: string;
  maxPlayers?: string;
  difficulty?: string;
  gameMode?: string;
};

type InitSetupInput = Partial<SetupDraft>;

type UpOptions = CommonOptions & {
  noInput?: boolean;
  noWait?: boolean;
  waitTimeout?: string;
};

type StatusOptions = CommonOptions & {
  json?: boolean;
};

type LogsOptions = CommonOptions & {
  follow?: boolean;
  since?: string;
  tail?: string;
};

type FirewallOptions = CommonOptions & {
  apply?: boolean;
  yes?: boolean;
};

type MoveOptions = CommonOptions & {
  yes?: boolean;
  dryRun?: boolean;
  start?: boolean;
  link?: boolean;
};

type UpgradeOptions = CommonOptions & {
  restart?: boolean;
  yes?: boolean;
};

export async function main(argv: string[]) {
  const program = buildProgram();
  let exitCode = 0;

  program
    .command("create")
    .description("Non-interactively write deployment files for automation")
    .argument("[dir]", "deployment directory")
    .option("--acme-email <email>", "BEACON_ACME_EMAIL written to .env (required when --mode custom)")
    .option("--admin <username>", "BOOTSTRAP_ADMIN_USERNAME written to .env")
    .option("--app-url <url>", "PUBLIC_APP_URL written to .env")
    .option("--beacon-version <version>", "concrete release tag written to .env (default: this CLI's version)", defaultBeaconVersion())
    .option("--force", "overwrite generated files")
    .option("--instance <name>", "unique Beacon instance name for Docker project/container names")
    .option("--memory <size>", "MC_MEMORY written to .env")
    .option("--mc-port <port>", "host TCP port for Minecraft; omitted means auto-pick from 25565 upward")
    .option("--mode <tailscale|custom|local>", "ingress mode")
    .option("--no-color", "disable ANSI color output")
    .option("--public-host <host>", "MC_PUBLIC_HOST written to .env")
    .option("--tailscale-auth-key <key>", "TS_AUTHKEY written to .env")
    .option("--tailscale-hostname <name>", "TS_HOSTNAME written to .env")
    .option("--timezone <name>", "TZ written to .env")
    .option("--mc-image <image>", `explicit MC_IMAGE written to .env (default: ${RECOMMENDED_MINECRAFT_IMAGE})`)
    .option("--mc-version <version>", `explicit MC_VERSION written to .env (default: ${RECOMMENDED_MINECRAFT_VERSION})`)
    .option("--motd <text>", "MC_MOTD written to .env")
    .option("--max-players <count>", "MC_MAX_PLAYERS written to .env")
    .option("--difficulty <level>", "MC_DIFFICULTY written to .env (peaceful|easy|normal|hard)")
    .option("--game-mode <mode>", "MC_MODE written to .env (survival|creative|adventure|spectator)")
    .option("--yes", "confirm writing deployment files from provided flags")
    .addHelpText(
      "after",
      [
        "",
        "Interactive setup (defaults to ~/.beacon):",
        "  $ beacon",
        "",
        "Automation (Tailscale ingress):",
        "  $ beacon create --yes --app-url https://mc.example.ts.net --tailscale-auth-key tskey-...",
        "",
        "Automation (custom domain ingress):",
        "  $ beacon create --yes --mode custom --app-url https://friends.example.com --acme-email ops@example.com",
        "",
        "Local (run on this machine; dashboard at http://localhost:3000):",
        "  $ beacon create --yes --mode local --mc-image itzg/minecraft-server:java25 --mc-version 26.3",
        "",
      ].join("\n"),
    )
    .action(async (dir: string | undefined, optionsArg: CreateOptions, command: Command) => {
      const options = commandOptions<CreateOptions>(optionsArg, command);
      applyColor(options);
      exitCode = await create(resolveDir(dir ?? options.dir), options);
    });

  withProjectOptions(program.command("doctor").description("Check Docker, compose files, and required .env values"))
    .action(async (optionsArg: CommonOptions, command: Command) => {
      const options = commandOptions<CommonOptions>(optionsArg, command);
      applyColor(options);
      exitCode = await doctor(resolveDir(options.dir));
    });

  withProjectOptions(program.command("firewall").description("Print or apply host firewall rules for the game + voice ports"))
    .option("--apply", "apply rules with `sudo ufw allow` (requires --yes)")
    .option("--yes", "confirm host firewall mutation when using --apply")
    .action(async (optionsArg: FirewallOptions, command: Command) => {
      const options = commandOptions<FirewallOptions>(optionsArg, command);
      applyColor(options);
      exitCode = await firewall(resolveDir(options.dir), {
        apply: options.apply === true,
        yes: options.yes === true,
      });
    });

  withProjectOptions(program.command("up").description("Preflight, pull, start, and wait for hosted beacon readiness"))
    .option("--no-input", "do not wait interactively for readiness")
    .option("--no-wait", "do not wait for runtime readiness")
    .option("--wait-timeout <seconds>", "readiness timeout", "300")
    .action(async (optionsArg: UpOptions, command: Command) => {
      const options = commandOptions<UpOptions>(optionsArg, command);
      applyColor(options);
      const wait = !options.noWait && !options.noInput;
      const waitTimeoutMs = parseWaitTimeout(options.waitTimeout);
      await warnIfFleetOverCommitsMemory(command, options.dir);
      exitCode = await runAcrossFleet(command, options.dir, "Starting", async (dir) => {
        // Register this beacon with the Atlas login broker before the stack
        // starts so the containers boot with their client credentials.
        // Idempotent (a no-op once registered). The outcome is surfaced but
        // never blocks the deploy: on failure (e.g. Atlas unreachable) sign-in
        // stays unavailable until `beacon auth register` succeeds + a restart.
        const registration = await registerBeaconAuth(dir, {});
        switch (registration.status) {
          case "registered":
            console.log(`✓ Registered with Atlas (client_id ${registration.clientId})`);
            break;
          case "already-registered":
            console.log("✓ Already registered with Atlas");
            break;
          case "error":
            // registration.error is already a composed sentence (e.g.
            // "Registration failed: could not reach …"); print it directly so
            // we don't stutter "failed: … failed:".
            console.warn(
              `⚠ ${registration.error} — login will be unavailable until \`beacon auth register\` succeeds; run \`beacon restart\` after`,
            );
            break;
        }
        return deployBeacon({ dir, wait, waitTimeoutMs });
      });
    });

  withProjectOptions(program.command("pull").description("Pull the pinned release images"))
    .action(async (optionsArg: CommonOptions, command: Command) => {
      const options = commandOptions<CommonOptions>(optionsArg, command);
      applyColor(options);
      exitCode = await runAcrossFleet(command, options.dir, "Pulling", (dir) => compose(dir, ["pull"]));
    });

  withProjectOptions(program.command("upgrade").description("Set BEACON_VERSION, pull images, and restart hosted beacons (the whole fleet unless --dir names one)").argument("[version]", "release tag", "latest"))
    .option("--no-restart", "pull the target images without restarting containers")
    .option("--yes", "confirm writing BEACON_VERSION and pulling images")
    .action(async (version: string, optionsArg: UpgradeOptions, command: Command) => {
      const options = commandOptions<UpgradeOptions>(optionsArg, command);
      applyColor(options);
      exitCode = await upgrade(command, options.dir, version, options);
    });

  withProjectOptions(program.command("restart").description("Recreate services to apply .env and refreshed compose templates"))
    .action(async (optionsArg: CommonOptions, command: Command) => {
      const options = commandOptions<CommonOptions>(optionsArg, command);
      applyColor(options);
      exitCode = await runAcrossFleet(command, options.dir, "Restarting", (dir) => restartBeacon(dir));
    });

  withProjectOptions(program.command("down").description("Stop and remove stack containers"))
    .action(async (optionsArg: CommonOptions, command: Command) => {
      const options = commandOptions<CommonOptions>(optionsArg, command);
      applyColor(options);
      exitCode = await runAcrossFleet(command, options.dir, "Stopping", (dir) => compose(dir, ["down"]));
    });

  withProjectOptions(
    program
      .command("move")
      .description("Move a beacon's project dir (world + backups) to a new path on this host")
      .argument("<dest>", "destination directory"),
  )
    .option("--yes", "skip the confirmation prompt")
    .option("--dry-run", "show what would move without changing anything")
    .option("--no-start", "leave the stack stopped after moving")
    .option("--no-link", "don't symlink the old path when moving the default ~/.beacon")
    .action(async (dest: string, optionsArg: MoveOptions, command: Command) => {
      const options = commandOptions<MoveOptions>(optionsArg, command);
      applyColor(options);
      exitCode = await moveProject({
        dir: resolveDir(options.dir),
        dest,
        yes: options.yes,
        dryRun: options.dryRun,
        start: options.start,
        link: options.link,
        runCompose: (dir, args) => compose(dir, args),
      });
    });

  withProjectOptions(
    program
      .command("nuke")
      .description("DESTROY everything: Beacon + Atlas containers, volumes, world, backups, and config (no undo)"),
  )
    .option("--yes", "skip the typed confirmation prompt")
    .option(
      "--include-ingress-state",
      "also wipe Caddy cert state (default: preserved to avoid Let's Encrypt's 5/week per-identifier rate limit)",
    )
    .addHelpText(
      "after",
      [
        "",
        "Wipes the world, backups, admin DB, Tailscale state, .env, and compose files.",
        "Caddy cert state (caddy-data, caddy-config) is preserved by default so a",
        "subsequent `beacon up` on the same domain reuses the Let's Encrypt cert",
        "instead of requesting a new one. Pass --include-ingress-state to wipe it too.",
        "Prompts for the literal word `nuke` unless --yes is passed.",
        "",
        "Examples:",
        "  $ beacon nuke",
        "  $ beacon nuke --yes",
        "  $ beacon nuke --yes --include-ingress-state",
      ].join("\n"),
    )
    .action(async (optionsArg: CommonOptions & { yes?: boolean; includeIngressState?: boolean }, command: Command) => {
      const options = commandOptions<CommonOptions & { yes?: boolean; includeIngressState?: boolean }>(optionsArg, command);
      applyColor(options);
      exitCode = await nukeBeacon({
        dir: resolveDir(options.dir),
        yes: options.yes === true,
        includeIngressState: options.includeIngressState === true,
      });
    });

  withProjectOptions(program.command("status").description("Probe compose, admin-rpc, web, and Minecraft health"))
    .option("--json", "print machine-readable JSON")
    .action(async (optionsArg: StatusOptions, command: Command) => {
      const options = commandOptions<StatusOptions>(optionsArg, command);
      applyColor(options);
      // --json keeps its single-beacon machine contract (one object, the
      // resolved dir). The human view reports the whole fleet by default.
      if (options.json) {
        exitCode = await printProjectStatus(resolveDir(options.dir), { json: true });
      } else {
        exitCode = await runAcrossFleet(command, options.dir, "Status", (dir) => printProjectStatus(dir));
      }
    });

  withProjectOptions(program.command("logs").description("Print recent stack logs").argument("[service...]", "service names"))
    .option("--follow", "keep streaming logs")
    .option("--since <duration>", "show logs since a Docker duration or timestamp")
    .option("--tail <lines>", "number of lines per service", "200")
    .action(async (services: string[], optionsArg: LogsOptions, command: Command) => {
      const options = commandOptions<LogsOptions>(optionsArg, command);
      applyColor(options);
      const explicit = {
        follow: command.getOptionValueSource("follow") === "cli",
        since: command.getOptionValueSource("since") === "cli",
        tail: command.getOptionValueSource("tail") === "cli",
      };
      exitCode = await logs(resolveDir(options.dir), services, options, explicit);
    });

  withProjectOptions(program.command("open").description("Open PUBLIC_APP_URL from .env"))
    .action(async (optionsArg: CommonOptions, command: Command) => {
      const options = commandOptions<CommonOptions>(optionsArg, command);
      applyColor(options);
      exitCode = await openProjectUrl(resolveDir(options.dir), "");
    });

  withProjectOptions(program.command("admin").description("Open PUBLIC_APP_URL/admin"))
    .action(async (optionsArg: CommonOptions, command: Command) => {
      const options = commandOptions<CommonOptions>(optionsArg, command);
      applyColor(options);
      exitCode = await openProjectUrl(resolveDir(options.dir), "/admin");
    });

  const ingressCmd = program.command("ingress").description("Manage the shared Caddy ingress for multi-beacon hosts");

  ingressCmd
    .command("status")
    .description("Show shared ingress state: running/stopped, registered domains")
    .option("--no-color", "disable ANSI color output")
    .action(async (optionsArg: CommonOptions, command: Command) => {
      const options = commandOptions<CommonOptions>(optionsArg, command);
      applyColor(options);
      exitCode = await ingressStatus();
    });

  ingressCmd
    .command("sync")
    .description("Regenerate the Caddyfile from registered beacons and reload")
    .option("--no-color", "disable ANSI color output")
    .action(async (optionsArg: CommonOptions, command: Command) => {
      const options = commandOptions<CommonOptions>(optionsArg, command);
      applyColor(options);
      exitCode = await ingressSync();
    });

  ingressCmd
    .command("logs")
    .description("Tail the shared ingress Caddy logs")
    .option("--follow", "keep streaming logs")
    .option("--tail <lines>", "number of lines", "100")
    .option("--no-color", "disable ANSI color output")
    .action(async (optionsArg: CommonOptions & { follow?: boolean; tail?: string }, command: Command) => {
      const options = commandOptions<CommonOptions & { follow?: boolean; tail?: string }>(optionsArg, command);
      applyColor(options);
      exitCode = await ingressLogs(options);
    });

  withProjectOptions(ingressCmd.command("migrate").description("Migrate a per-stack Caddy beacon to the shared ingress"))
    .action(async (optionsArg: CommonOptions, command: Command) => {
      const options = commandOptions<CommonOptions>(optionsArg, command);
      applyColor(options);
      exitCode = await ingressMigrate(resolveDir(options.dir));
    });

  const authCmd = program
    .command("auth")
    .description("Register this beacon with the Atlas Minecraft-login broker");

  withProjectOptions(
    authCmd
      .command("register")
      .description("Register this beacon with Atlas and write its client credentials to .env")
      .option("--force", "re-register even if credentials already exist"),
  ).action(async (optionsArg: CommonOptions & { force?: boolean }, command: Command) => {
    const options = commandOptions<CommonOptions & { force?: boolean }>(optionsArg, command);
    applyColor(options);
    exitCode = await beaconAuthRegister(resolveDir(options.dir), { force: options.force });
  });

  withProjectOptions(
    authCmd
      .command("sync")
      .description("Update this beacon's Atlas registration to the current PUBLIC_APP_URL"),
  ).action(async (optionsArg: CommonOptions, command: Command) => {
    const options = commandOptions<CommonOptions>(optionsArg, command);
    applyColor(options);
    exitCode = await beaconAuthSync(resolveDir(options.dir));
  });

  withProjectOptions(
    authCmd
      .command("rotate-secret")
      .description("Rotate this beacon's Atlas client secret"),
  ).action(async (optionsArg: CommonOptions, command: Command) => {
    const options = commandOptions<CommonOptions>(optionsArg, command);
    applyColor(options);
    exitCode = await beaconAuthRotateSecret(resolveDir(options.dir));
  });

  withProjectOptions(
    authCmd.command("status").description("Show this beacon's Atlas auth registration status"),
  ).action(async (optionsArg: CommonOptions, command: Command) => {
    const options = commandOptions<CommonOptions>(optionsArg, command);
    applyColor(options);
    exitCode = await beaconAuthStatus(resolveDir(options.dir));
  });

  registerConfigCommands(program, {
    projectEnv: async (dir) => readProjectEnv(resolveDir(dir)).catch(() => undefined),
    setExitCode: (code) => {
      exitCode = code;
    },
  });

  if (isTuiInvocation(argv)) {
    const options = parseTuiOptions(argv);
    applyColor(options);
    if (!canUseTui()) {
      program.outputHelp();
      return 0;
    }
    const dir = resolveDir(options.dir);
    if (!(await isProjectConfigured(dir))) {
      if (!options.dirExplicit) {
        const projects = await listKnownProjects();
        if (projects.length > 0) return runTui(projects[0]!.dir);
      }
      const result = await runOnboardingFlow(dir);
      if (result.kind === "cancelled") return 0;
      // Configured + deployed: hand off to the control room.
      return runTui(result.dir);
    }
    return runTui(dir);
  }

  try {
    await program.parseAsync(argv, { from: "user" });
    return exitCode;
  } catch (err) {
    if (err instanceof CommanderError) return err.exitCode;
    throw err;
  }
}

function buildProgram() {
  return new Command()
    .name("beacon")
    .description("Deploy and operate Beacon Minecraft servers.")
    .version(cliVersion(), "--version", "print version")
    .showSuggestionAfterError()
    .exitOverride()
    .option("--dir <path>", "project directory", defaultProjectDir())
    .option("--no-color", "disable ANSI color output")
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  $ beacon                     # creates/opens ~/.beacon",
        "  $ beacon create --yes --app-url https://mc.example.ts.net --tailscale-auth-key tskey-...",
        "  $ beacon up",
        "  $ beacon status --json",
        "  $ beacon logs --follow",
        "  $ beacon admin",
        "  $ beacon config plan          # diff beacon.yaml against the live beacon",
        "  $ beacon --dir ~/other-beacon # open or create a specific beacon",
        "",
        "Day-to-day admin (people, invites, snapshots, audit, etc.) lives in the",
        "web dashboard. The CLI deploys, updates, starts, stops, and opens it.",
        "",
        "Docs: docs/CLI.md",
      ].join("\n"),
    );
}

function isTuiInvocation(argv: string[]) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--no-color") continue;
    if (arg === "--dir") {
      i += 1;
      continue;
    }
    if (arg?.startsWith("--dir=")) continue;
    return false;
  }
  return true;
}

function parseTuiOptions(argv: string[]): CommonOptions & { dirExplicit: boolean } {
  let dir: string | undefined;
  let noColor = false;
  let dirExplicit = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--no-color") {
      noColor = true;
      continue;
    }
    if (arg === "--dir") {
      dir = argv[i + 1];
      dirExplicit = true;
      i += 1;
      continue;
    }
    if (arg?.startsWith("--dir=")) {
      dir = arg.slice("--dir=".length);
      dirExplicit = true;
    }
  }
  return { dir, noColor, dirExplicit };
}

function canUseTui() {
  return Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY);
}

/**
 * A directory is "configured" once onboarding or non-interactive create has
 * scaffolded compose files AND filled in every required .env value.
 * Bare `beacon` routes through onboarding until then.
 */
async function isProjectConfigured(dir: string): Promise<boolean> {
  const project = await inspectProject(dir);
  return project.hasCompose && project.hasReleaseOverlay && project.missingEnv.length === 0;
}

async function runOnboardingFlow(dir: string): Promise<{ kind: "completed"; dir: string } | { kind: "cancelled" }> {
  try {
    const mcPort = await suggestMinecraftPort();
    const instanceName = resolveUniqueInstanceName(deriveInstanceName(dir), await usedInstanceNames(dir));
    return await runOnboarding(dir, { mcPort, instanceName });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`${ansi.yellow("Onboarding error:")} ${message}`);
    return { kind: "cancelled" };
  }
}

function withProjectOptions(command: Command) {
  return command
    .option("--dir <path>", "project directory", defaultProjectDir())
    .option("--no-color", "disable ANSI color output");
}

function commandOptions<T extends CommonOptions>(options: T, command?: Command): T {
  if (command && typeof command.optsWithGlobals === "function") {
    return command.optsWithGlobals() as T;
  }
  return options;
}

async function runTui(dir: string) {
  return runBeaconTui(dir, runChoice);
}

async function runChoice(choice: Exclude<TuiChoice, "quit">, dir: string) {
  const action = actionForChoice(choice);
  if (!action) return 1;

  switch (action.value) {
    case "doctor":
      return doctor(dir);
    case "up":
      return deployBeacon({ dir, wait: true, waitTimeoutMs: 5 * 60 * 1000 });
    case "pull":
      return compose(dir, ["pull"]);
    case "upgrade":
      // `latest` opens the release picker (the picker selection is the user's
      // confirmation). Without a concrete target, upgrade() would otherwise
      // print a plan and return 1, silently no-opping from the dashboard.
      return upgrade(undefined, dir, "latest", { yes: true });
    case "restart":
      return restartBeacon(dir);
    case "down":
      return compose(dir, ["down"]);
    case "status":
      return printProjectStatus(dir);
    case "logs":
      return logs(dir, [], { follow: true });
    case "open":
      return openProjectUrl(dir, "");
    case "admin":
      return openProjectUrl(dir, "/admin");
  }
  return 1;
}

async function create(dir: string, options: CreateOptions) {
  if (options.yes !== true) {
    throw new Error(
      "`beacon create` is non-interactive. Run `beacon --dir <path>` for guided setup and deploy, or pass `--yes` with explicit deployment flags.",
    );
  }

  const setupInput = await createSetupInput(dir, options);
  const draft = createSetupDraft(setupInput);
  const errors = validateSetup(draft);
  // Local mode derives http://localhost:3000; every other mode needs an explicit URL.
  if (draft.ingressMode !== "local" && (options.appUrl == null || options.appUrl.trim().length === 0)) {
    errors.appUrl = "Public web URL is required for non-interactive create. Pass --app-url <https-url>.";
  }
  if (Object.keys(errors).length > 0) {
    throw new Error(formatSetupErrors(errors));
  }

  const config = setupDraftToConfig(draft);
  const target = await initProject({
    dir: draft.dir,
    force: options.force === true,
    ...config,
  });
  await rememberProject(target, config.instanceName);

  if (config.ingressMode === "custom") {
    const others = await otherCustomDomainBeacons(target);
    if (others.length > 0) {
      console.log(
        ansi.dim(`Shared ingress: this beacon joins ${others.length} other custom-domain beacon(s) via the shared Caddy.`),
      );
    }
  }

  console.log(
    frame("Beacon project ready", [
      `${ansi.bold("Directory")} ${target}`,
      `${ansi.bold("Beacon")} ${config.instanceName}`,
      `${ansi.bold("Minecraft")} ${config.publicHost || "host"}:${config.mcPort}`,
      `${ansi.bold("Secrets")} generated for RCON, admin-rpc, and session signing`,
      `${ansi.bold("Config")} ${path.join(target, ".env")}`,
      `${ansi.bold("Check")} beacon doctor --dir ${target}`,
      `${ansi.bold("Firewall")} beacon firewall --dir ${target}`,
      `${ansi.bold("Start")} beacon up --dir ${target}`,
      `${ansi.bold("Open")} beacon admin --dir ${target}`,
    ]),
  );

  return 0;
}

async function createSetupInput(dir: string, options: CreateOptions): Promise<InitSetupInput> {
  const mcPort = options.mcPort ?? await suggestMinecraftPort();
  const instanceName = await resolveInstanceName(dir, options.instance);
  return {
    dir,
    adminUsername: options.admin,
    acmeEmail: options.acmeEmail,
    appUrl: options.appUrl,
    beaconVersion: options.beaconVersion,
    instanceName,
    ingressMode: parseModeFlag(options.mode),
    memory: options.memory,
    mcPort,
    publicHost: options.publicHost,
    tailscaleAuthKey: options.tailscaleAuthKey,
    tailscaleHostname: options.tailscaleHostname,
    timezone: options.timezone,
    mcImage: options.mcImage,
    mcVersion: options.mcVersion,
    motd: options.motd,
    maxPlayers: options.maxPlayers,
    difficulty: parseDifficultyFlag(options.difficulty),
    gameMode: parseGameModeFlag(options.gameMode),
  };
}

function formatSetupErrors(errors: Partial<Record<keyof InitSetupInput, string>>) {
  return [
    "non-interactive create needs valid deployment options:",
    ...Object.entries(errors).map(([field, error]) => `  ${field}: ${error}`),
  ].join("\n");
}

function parseModeFlag(raw: string | undefined): IngressMode | undefined {
  const value = raw?.trim().toLowerCase();
  if (value == null || value.length === 0) return undefined;
  if (value === "tailscale" || value === "custom" || value === "local") return value;
  throw new Error(`--mode must be 'tailscale', 'custom', or 'local' (got '${value}')`);
}

function parseDifficultyFlag(raw: string | undefined): McDifficulty | undefined {
  const value = raw?.trim().toLowerCase();
  if (value == null || value.length === 0) return undefined;
  if (value === "peaceful" || value === "easy" || value === "normal" || value === "hard") return value;
  throw new Error(`--difficulty must be peaceful|easy|normal|hard (got '${value}')`);
}

function parseGameModeFlag(raw: string | undefined): McGameMode | undefined {
  const value = raw?.trim().toLowerCase();
  if (value == null || value.length === 0) return undefined;
  if (value === "survival" || value === "creative" || value === "adventure" || value === "spectator") return value;
  throw new Error(`--game-mode must be survival|creative|adventure|spectator (got '${value}')`);
}

async function suggestMinecraftPort(): Promise<string> {
  const used = new Set<number>();
  for (const project of await listKnownProjects()) {
    try {
      const env = await readProjectEnv(project.dir);
      const raw = env.get("MC_HOST_PORT")?.trim() || env.get("MC_PUBLIC_PORT")?.trim();
      const port = Number(raw);
      if (Number.isInteger(port) && port >= 1 && port <= 65535) used.add(port);
    } catch {
      // Ignore unreadable registered projects; docker/create validation will
      // catch real problems when that project is operated.
    }
  }

  for (let port = 25565; port <= 25664; port += 1) {
    if (used.has(port)) continue;
    if (await isPortAvailable(port).catch(() => false)) return String(port);
  }
  return "25565";
}

/**
 * Pick a unique Docker identity for a new beacon. An explicit `--instance` that
 * collides with another registered project is rejected (don't silently rename
 * what the operator asked for); a name derived from the directory is
 * auto-suffixed so two beacons never share container names or a tailnet host.
 */
async function resolveInstanceName(dir: string, explicit?: string): Promise<string> {
  const taken = await usedInstanceNames(dir);
  if (explicit != null && explicit.trim().length > 0) {
    const name = normalizeInstanceName(explicit);
    if (taken.has(name)) {
      throw new Error(
        `Beacon instance "${name}" is already used by another registered project. Pass a different --instance.`,
      );
    }
    return name;
  }
  return resolveUniqueInstanceName(deriveInstanceName(dir), taken);
}


async function ingressStatus(): Promise<number> {
  const status = await getIngressStatus();
  const lines = [
    `${ansi.bold("Running")} ${status.running ? ansi.green("yes") : ansi.red("no")}`,
    `${ansi.bold("Directory")} ${status.dir}`,
    `${ansi.bold("ACME email")} ${status.acmeEmail || ansi.dim("(not set)")}`,
    "",
    ansi.bold("Registered domains"),
    ...(status.domains.length > 0
      ? status.domains.map((d) => `  ${d.domain} → ${d.webContainer}:3000`)
      : [ansi.dim("  (none)")]),
  ];
  console.log(frame("Shared ingress", lines));
  return 0;
}

async function ingressSync(): Promise<number> {
  await syncIngress();
  const status = await getIngressStatus();
  if (status.domains.length === 0) {
    console.log(ansi.dim("No shared-ingress beacons registered. Ingress stopped."));
  } else {
    console.log(`Caddyfile regenerated with ${status.domains.length} domain(s). Ingress ${status.running ? "reloaded" : "started"}.`);
  }
  return 0;
}

async function ingressLogs(options: { follow?: boolean; tail?: string }): Promise<number> {
  const dir = ingressDir();
  const args = ["compose", "logs", "caddy"];
  if (options.follow) args.push("--follow");
  if (options.tail) args.push("--tail", options.tail);
  const result = await run("docker", args, { cwd: dir });
  return result.code;
}

async function ingressMigrate(dir: string): Promise<number> {
  const env = await readProjectEnv(dir).catch(() => new Map<string, string>());
  const profiles = env.get("COMPOSE_PROFILES") ?? "";

  if (!profiles.includes("custom-domain")) {
    console.log(ansi.dim("This beacon does not use custom-domain ingress. Nothing to migrate."));
    return 0;
  }

  if (profiles.includes("custom-domain-shared")) {
    console.log(ansi.dim("This beacon already uses the shared ingress."));
    return 0;
  }

  console.log("Migrating to shared ingress…");
  console.log(ansi.dim("  • Copying caddy-data volume to shared ingress"));
  console.log(ansi.dim("  • Switching COMPOSE_PROFILES to custom-domain-shared"));

  await migrateToSharedIngress(dir);

  console.log(ansi.green("Migration complete."));
  console.log(`Run ${ansi.bold(`beacon up --dir ${dir}`)} to restart with the shared ingress.`);
  return 0;
}

function parseWaitTimeout(raw: string | undefined) {
  if (raw == null) return 5 * 60 * 1000;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 1) {
    throw new Error("--wait-timeout must be a positive number of seconds");
  }
  return seconds * 1000;
}

async function doctor(dir: string) {
  const checks: Array<[string, boolean, string]> = [];
  const project = await inspectProject(dir);

  checks.push(["Docker CLI", await commandExists("docker"), "Install Docker Engine before booting Beacon."]);
  checks.push(["Compose file", project.hasCompose, "Run `beacon` in this directory to configure and deploy it."]);
  checks.push(["Release overlay", project.hasReleaseOverlay, "Run `beacon` in this directory to configure and deploy it."]);
  checks.push([
    ".env required values",
    project.missingEnv.length === 0,
    `Set ${project.missingEnv.join(", ")} in ${project.envPath}.`,
  ]);

  // Only meaningful once the compose files exist; a missing-file install is
  // already flagged above with a clearer fix.
  if (project.hasCompose && project.hasReleaseOverlay) {
    const drift = await projectTemplateDrift(dir).catch(() => [] as string[]);
    checks.push([
      "Generated files current",
      drift.length === 0,
      `Stale compose templates (${drift.join(", ")}); run \`beacon upgrade\` or \`beacon restart\` to refresh.`,
    ]);
  }

  if (await commandExists("docker")) {
    const composeVersion = await run("docker", ["compose", "version"], { quiet: true });
    checks.push(["Docker Compose v2", composeVersion.code === 0, "Install Docker Compose v2."]);
  }

  const lines = checks.map(([name, ok, fix]) => {
    const mark = ok ? ansi.green("ok") : ansi.red("fail");
    return `${mark.padEnd(12)} ${ansi.bold(name)}${ok ? "" : ` ${ansi.dim(fix)}`}`;
  });

  // Advisory (doesn't fail doctor): a `latest`/unset pin still runs, but the
  // Updates page can't show which version is live and can't detect updates.
  const pinned = project.env.get("BEACON_VERSION")?.trim();
  if (project.hasCompose && !(pinned != null && isConcreteVersion(pinned))) {
    lines.push(
      `${ansi.yellow("warn").padEnd(12)} ${ansi.bold("BEACON_VERSION")} ${ansi.dim(
        `is ${pinned ? `"${pinned}"` : "unset"}; pin a concrete release (\`beacon upgrade\`) so /admin/updates shows your version.`,
      )}`,
    );
  }

  lines.unshift(`${ansi.bold("Host")} ${os.platform()} ${os.release()}`);
  console.log(frame("Beacon doctor", lines));

  return checks.every(([, ok]) => ok) ? 0 : 1;
}

async function compose(dir: string, ...commands: string[][]) {
  const composeOptions = await projectComposeOptions(dir);
  if (composeOptions.sharedIngress) await ensureIngressNetwork();
  for (const command of commands) {
    const result = await run("docker", composeArgs(command, composeOptions), { cwd: dir });
    if (result.code !== 0) return result.code;
  }
  return 0;
}

/**
 * Restart the stack so `.env` and template changes take effect.
 *
 * `docker compose restart` reuses each container's baked-in config, so an
 * edited `.env` value (e.g. a freshly added GH_TOKEN) never reaches the
 * process. We instead refresh any drifted compose templates, then
 * `up -d --force-recreate` to rebuild every container from current `.env` —
 * the same "bounce everything" disruption as before, now actually applying
 * config. Output is captured (not streamed) so this is safe to run inside the
 * dashboard's in-app output panel without corrupting the alternate screen.
 */
async function restartBeacon(dir: string): Promise<number> {
  // Template refresh only in lockstep with this beacon's pin. On a shared
  // host another beacon's upgrade may have fast-forwarded the host CLI; a
  // restart of THIS (older-pinned) beacon must not render the newer CLI's
  // templates against its older images.
  const pinned = await readBeaconVersion(dir);
  const lockstep = !isConcreteVersion(pinned) || templatesInLockstep(pinned);
  const refreshed = lockstep
    ? await syncProjectTemplates(dir).catch(() => [] as string[])
    : [];
  if (!lockstep) {
    console.log(ansi.dim(
      `Compose templates left untouched (CLI ${cliVersion()}, beacon pinned to ${pinned}); ` +
        `run \`beacon upgrade\` to move them together.`,
    ));
  }
  if (refreshed.length > 0) {
    console.log(`${ansi.bold("Refreshed")} generated compose files: ${refreshed.join(", ")}`);
  }

  const composeOptions = await projectComposeOptions(dir);
  if (composeOptions.sharedIngress) await ensureIngressNetwork();
  // Force-recreate the Beacon services so `.env` edits land, but leave a
  // Beacon-managed minecraft container alone — rebuilding it from `.env`
  // would revert the loadout applied from the dashboard.
  const env = await readProjectEnv(dir).catch(() => new Map<string, string>());
  const result = await composeUpPreservingMinecraft({
    dir,
    composeOptions,
    containerName: env.get("MINECRAFT_CONTAINER"),
    forceRecreate: true,
    quiet: true,
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.preservedMinecraft) {
    console.log(ansi.dim(
      "Minecraft container preserved (Beacon-managed): server settings apply from the dashboard, not .env.",
    ));
  }

  if (shouldSyncSharedIngress(composeOptions) && result.code === 0) {
    await syncIngress();
  }

  return result.code;
}

type LogsExplicitFlags = { follow: boolean; since: boolean; tail: boolean };

async function logs(
  dir: string,
  services: string[],
  options: LogsOptions,
  explicit: LogsExplicitFlags = { follow: false, since: false, tail: false },
) {
  const args = ["logs"];
  if (options.follow) args.push("--follow");
  if (options.since) args.push("--since", options.since);
  if (options.tail) {
    const tail = Number(options.tail);
    if (!Number.isInteger(tail) || tail < 0) {
      console.error(`${ansi.red("Invalid --tail:")} expected a non-negative integer.`);
      return 1;
    }
    args.push("--tail", String(tail));
  }

  // Interactive, default invocation → open the in-TUI log viewer. Anything
  // that smells like scripting (piped stdout, service filters, any of
  // --since/--tail/--follow set explicitly) stays on the raw
  // `docker compose logs` path so `beacon logs | grep` and
  // `beacon logs admin-rpc --since 1h` keep behaving like a Unix tool.
  const wantsTui =
    canUseTui() &&
    process.env.BEACON_TUI !== "plain" &&
    services.length === 0 &&
    !explicit.follow &&
    !explicit.since &&
    !explicit.tail;
  if (wantsTui) {
    const { promptLogViewer } = await import("./ink/dashboard/run.js");
    await promptLogViewer(dir);
    return 0;
  }

  return compose(dir, [...args, ...services]);
}

/** Current pinned release for a beacon dir, or `latest` if unset/unreadable. */
async function readBeaconVersion(dir: string): Promise<string> {
  const env = await readProjectEnv(dir).catch(() => new Map<string, string>());
  return env.get("BEACON_VERSION")?.trim() || "latest";
}

/**
 * Upgrade beacons to a release. With an explicit `--dir` (or the web helper,
 * which always pins one), just that beacon; otherwise every registered beacon
 * on this host — consistent with `up`/`down`/`restart`. Target resolution and
 * the host-CLI self-update are global (one binary, one "latest"), so they run
 * once here; the re-exec then re-fans the per-beacon deploys with the new CLI.
 */
async function upgrade(
  command: Command | undefined,
  dirOption: string | undefined,
  version: string,
  options: UpgradeOptions,
): Promise<number> {
  const requested = version.trim();
  if (!requested) {
    console.error(`${ansi.red("Invalid option:")} version must not be empty.`);
    return 1;
  }

  // Resolve the target to a concrete release ONCE for the whole fleet. `latest`
  // is a sentinel meaning "let me choose": interactively it opens the release
  // picker, otherwise it resolves to the newest published release. The picker
  // selection doubles as confirmation, so it implies `--yes`. A concrete version
  // is taken as typed; any other moving tag is rejected so BEACON_VERSION is
  // always pinnable.
  let target: string;
  if (isLatestSentinel(requested)) {
    let resolved: string | null;
    try {
      resolved = await resolveUpgradeTarget(resolveDir(dirOption));
    } catch (err) {
      console.error(`${ansi.red("Could not resolve a release to upgrade to:")} ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
    if (resolved == null) {
      console.log(ansi.dim("Upgrade cancelled."));
      return 0;
    }
    target = resolved;
    options = { ...options, yes: true };
  } else if (!isConcreteVersion(requested)) {
    console.error(`${ansi.red("Invalid version:")} "${requested}" — pass a concrete release like 0.23.0.`);
    return 1;
  } else {
    target = requested;
  }

  // Without a command object (the interactive dashboard, which targets the one
  // beacon it was opened on) treat it as an explicit single target.
  const explicit = command ? dirIsExplicit(command) : true;
  const dirs = command ? await fleetDirs(command, dirOption) : [resolveDir(dirOption)];

  if (!options.yes) {
    const lines = [`${ansi.bold("Target")} ${target}`];
    if (dirs.length === 1) {
      lines.push(`${ansi.bold("Current")} ${await readBeaconVersion(dirs[0]!)}`);
    } else {
      lines.push(`${ansi.bold("Beacons")} (${dirs.length})`);
      for (const beaconDir of dirs) {
        lines.push(`  ${path.basename(beaconDir)}  ${await readBeaconVersion(beaconDir)} → ${target}`);
      }
    }
    lines.push(
      `${ansi.bold("Action")} update CLI to ${target}, write BEACON_VERSION, refresh templates, pull images${options.restart === false ? "" : ", recreate changed services"}`,
    );
    lines.push(
      `${ansi.bold("Run")} beacon upgrade ${target} --yes${explicit ? ` --dir ${dirs[0]}` : ""}${options.restart === false ? " --no-restart" : ""}`,
    );
    console.log(frame("Beacon upgrade plan", lines));
    return 1;
  }

  // Host-wide mutex: a web-triggered upgrade runs in the fixed-name helper
  // container (see @beacon/shared/upgrade-helper); never race it from the
  // terminal. The helper itself skips this check — it IS the lock holder.
  if (process.env.BEACON_UPGRADE_STATUS_FILE == null) {
    const hold = await runningUpgradeHelperHold();
    if (hold) {
      console.error(ansi.red(hostBusyReason(hold)));
      return 1;
    }
  }

  // Bring the host CLI to the target FIRST (once), then re-run with the new
  // binary so the target's compose templates — not this older CLI's — are what
  // deploy across the fleet. Only the interactive host path self-updates (never
  // the web helper, never a re-exec). A failed self-update aborts rather than
  // deploying target images against this older CLI's templates — the drift this
  // flow exists to prevent. The re-exec drops `--dir` when the operator didn't
  // set one, so the new binary re-fans across the whole fleet.
  if (
    shouldSelfUpdate({
      target,
      interactive: canUseTui(),
      isHelper: process.env.BEACON_UPGRADE_STATUS_FILE != null,
      alreadyUpdated: process.env.BEACON_SELF_UPDATED === "1",
    })
  ) {
    if (selfUpdateCli(target)) return reExecUpgrade(target, explicit ? resolveDir(dirOption) : undefined);
    // The hint from selfUpdateCli already tells the operator how to recover.
    return 1;
  }

  if (command && !explicit) {
    return runAcrossFleet(command, dirOption, "Upgrading", (dir) => upgradeOne(dir, target, options));
  }
  return upgradeOne(dirs[0]!, target, options);
}

/** Upgrade a single beacon: write the pin, refresh templates, deploy, roll back on a failed health gate. */
async function upgradeOne(dir: string, target: string, options: UpgradeOptions): Promise<number> {
  const current = await readBeaconVersion(dir);

  // No-op unless this process is the web-upgrade helper.
  const reporter = startUpgradeReporter(target);

  // Refuse before touching anything when the host can't absorb an image pull
  // + service recreate. A clear error here beats the OOM killer freezing the
  // VPS halfway through. The helper measures disk via the status-file
  // filesystem (/data lives under /var/lib/docker, where the pull lands);
  // host runs measure the project dir.
  const statusFile = process.env.BEACON_UPGRADE_STATUS_FILE?.trim();
  const gate = await checkUpgradeResources(statusFile ? path.dirname(statusFile) : dir);
  if (!gate.ok) {
    const error = gate.failures.join("\n");
    if (reporter.active) reporter.finish("failed", { error });
    else console.error(`${ansi.red("Upgrade refused.")}\n${error}`);
    return 1;
  }

  await writeProjectEnvValue(dir, "BEACON_VERSION", target);

  // Deliver compose-template changes to installs scaffolded by an older CLI.
  // Lockstep only: templates must come from the CLI build that MATCHES the
  // pin (the helper runs the target CLI image; the host path self-updates
  // first). A skewed CLI — e.g. bumped by another beacon's web upgrade on a
  // shared host — must not render its templates against this beacon's
  // different image version. Snapshot first so a failed upgrade can restore
  // the old topology alongside the old image (see rollback below).
  const templateSnapshot = await snapshotProjectTemplates(dir);
  const lockstep = templatesInLockstep(target);
  const refreshed = lockstep
    ? await syncProjectTemplates(dir).catch(() => [] as string[])
    : [];
  if (!lockstep) {
    const note =
      `Compose templates left untouched: this CLI is ${cliVersion()} but the target is ` +
      `${target}; templates only sync from a matching CLI.`;
    if (reporter.active) reporter.phase("starting", note);
    else console.log(ansi.dim(note));
  }
  if (refreshed.length > 0) {
    const note = `Refreshed generated compose files from templates: ${refreshed.join(", ")}.`;
    if (reporter.active) reporter.phase("starting", note);
    else console.log(`${ansi.bold("Refreshed")} ${refreshed.join(", ")} from bundled templates.`);
  }

  if (options.restart === false) {
    // Same selective pull as the deploy path: only the Beacon images, never a
    // surprise re-resolve of mutable upstream tags (minecraft/tailscale/caddy).
    const composeOptions = await projectComposeOptions(dir);
    const services = planPullServices(await listComposeServices(dir, composeOptions));
    const code = await compose(dir, ["--parallel", "2", "pull", ...services]);
    reporter.finish(
      code === 0 ? "succeeded" : "failed",
      code === 0 ? {} : { error: "docker compose pull failed" },
    );
    return code;
  }

  const code = await deployBeacon({
    dir,
    wait: true,
    waitTimeoutMs: 5 * 60 * 1000,
    reporter,
  });
  if (code === 0) {
    // Disk hygiene: drop images superseded by this upgrade (keep current +
    // previous for fast rollback). Best-effort — never fails the upgrade.
    await pruneSupersededImages(target, current);
    const ingressNote = await helperIngressNote(dir, reporter);

    const hostCliDir = process.env.BEACON_HOST_CLI_DIR;
    if (!reporter.active) {
      if (hostCliDir) updateHostCli(hostCliDir, target, dir);
      return 0;
    }

    const outcome = hostCliDir ? updateHostCli(hostCliDir, target, dir) : "missing";
    reporter.finish("succeeded", {
      message: `${hostCliUpdateStatusMessage(target, dir, outcome)}${ingressNote}`,
    });
    return 0;
  }

  // Health gate failed: roll back so a bad release can't leave the stack down.
  const rollbackMsg = `Upgrade to ${target} failed; rolling back to ${current}.`;
  if (reporter.active) reporter.phase("rolling-back", rollbackMsg);
  else console.error(`${ansi.red("Upgrade failed.")} ${rollbackMsg}`);

  // Restore the old compose topology too — rolling back only the image tag onto
  // a refreshed-topology compose could leave the old image pointed at new
  // wiring and fail to come up, defeating the rollback.
  await restoreProjectTemplates(dir, templateSnapshot);
  await writeProjectEnvValue(dir, "BEACON_VERSION", current);
  const rollbackCode = await deployBeacon({
    dir,
    wait: true,
    waitTimeoutMs: 5 * 60 * 1000,
  });
  if (rollbackCode === 0) {
    reporter.finish("rolledback", { message: `Rolled back to ${current}.` });
  } else {
    reporter.finish("failed", {
      error: `Upgrade to ${target} failed and rollback to ${current} did not complete cleanly.`,
    });
  }
  return code;
}

/**
 * Whether this CLI build may render compose templates for `target`. The
 * lockstep model: templates ship inside the CLI, so only the build matching
 * the pinned version may write them. Dev builds ("0.0.0") always sync —
 * template iteration is the point of a source checkout.
 */
function templatesInLockstep(target: string): boolean {
  if (!isReleaseBuild()) return true;
  return normalizeVersion(cliVersion()) === normalizeVersion(target);
}

/** Best-effort post-upgrade image cleanup; output goes to the (kept) logs. */
async function pruneSupersededImages(target: string, previous: string): Promise<void> {
  try {
    const result = await pruneBeaconImages({ keepVersions: [target, previous] });
    if (result.error) {
      console.log(ansi.dim(`Image prune skipped: ${result.error}`));
      return;
    }
    if (result.removed.length > 0) {
      console.log(
        ansi.dim(`Pruned ${result.removed.length} superseded Beacon image${result.removed.length === 1 ? "" : "s"}.`),
      );
    }
  } catch {
    // hygiene must never fail an upgrade that succeeded
  }
}

/**
 * Success-message suffix for web-helper runs on shared-ingress hosts: the
 * helper deliberately never rewrites host ingress state (#247), so releases
 * that change ingress behavior need one host-side deploy to land it. Silent
 * deferral was the old failure mode — say it instead.
 */
async function helperIngressNote(dir: string, reporter: { active: boolean }): Promise<string> {
  if (!reporter.active) return "";
  const composeOptions = await projectComposeOptions(dir);
  if (!composeOptions.sharedIngress) return "";
  return (
    " Note: shared-ingress config sync is skipped during web upgrades; if this release " +
    "changed ingress behavior, run `beacon up` on the host once."
  );
}

/** `latest` (or a blank value) means "choose a release" rather than a pin. */
function isLatestSentinel(value: string): boolean {
  const v = value.trim().toLowerCase();
  return v === "" || v === "latest";
}

/**
 * Turn a "latest" request into a concrete release. Interactively, open the
 * picker (returns null if the operator cancels). Non-interactively (CI, a
 * `--no-color` pipeline), fall back to the newest published release. Throws if
 * the releases can't be fetched so the caller surfaces a real reason.
 */
async function resolveUpgradeTarget(dir: string): Promise<string | null> {
  if (canUseTui() && process.env.BEACON_TUI !== "plain") {
    let current: string | null = null;
    try {
      current = (await readProjectEnv(dir)).get("BEACON_VERSION")?.trim() ?? null;
    } catch {
      current = null;
    }
    const { promptVersionPicker } = await import("./ink/dashboard/run.js");
    return promptVersionPicker(current != null && isConcreteVersion(current) ? current : null);
  }

  const newest = defaultRelease(await fetchReleases());
  if (newest == null) throw new Error("No published releases found.");
  return newest.version;
}

async function openProjectUrl(dir: string, suffix: string) {
  let env: Map<string, string>;
  try {
    env = await readProjectEnv(dir);
  } catch {
    console.error(`${ansi.red("Missing .env:")} run this from a Beacon project or pass --dir <path>.`);
    return 1;
  }

  const base = env.get("PUBLIC_APP_URL")?.trim();
  if (!base) {
    console.error(`${ansi.red("Missing PUBLIC_APP_URL:")} set it in ${path.join(dir, ".env")}.`);
    return 1;
  }

  return openUrl(new URL(suffix, ensureTrailingSlash(base)).toString());
}

async function openUrl(url: string) {
  console.log(`${ansi.bold("Opening")} ${url}`);
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const argv = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const result = await run(command, argv);
  return result.code;
}

function applyColor(options: CommonOptions) {
  if (options.noColor) setColorEnabled(false);
}

function resolveDir(dir: string | undefined) {
  return path.resolve(dir ?? defaultProjectDir());
}

/**
 * Did the operator explicitly target a beacon with `--dir`? The flag is defined
 * on both the program (global) and each subcommand (via withProjectOptions),
 * each with a default, so a value alone can't distinguish "chosen" from
 * "defaulted" — only the source can. Checking both layers covers `beacon up
 * --dir X` (subcommand) and `beacon --dir X up` (global).
 */
function dirIsExplicit(command: Command): boolean {
  const layers = [command, command.parent].filter(Boolean) as Command[];
  return layers.some(
    (cmd) => typeof cmd.getOptionValueSource === "function" && cmd.getOptionValueSource("dir") === "cli",
  );
}

/**
 * Beacons a fleet-wide lifecycle command should act on. With an explicit
 * `--dir`, just that one; otherwise every beacon registered on this host so
 * `beacon up`/`down`/`pull`/`restart` operate on the whole fleet. Falls back to
 * the resolved (default) directory when nothing is registered yet.
 */
async function fleetDirs(command: Command, dir: string | undefined): Promise<string[]> {
  if (dirIsExplicit(command)) return [resolveDir(dir)];
  const projects = await listKnownProjects();
  return projects.length > 0 ? projects.map((project) => project.dir) : [resolveDir(dir)];
}

/**
 * Run a lifecycle op across the resolved fleet. A single target keeps the
 * command's original single-beacon output; multiple targets get a per-beacon
 * header and a fleet summary, with failures isolated so one bad beacon never
 * aborts the rest. Returns nonzero if any beacon failed.
 */
async function runAcrossFleet(
  command: Command,
  dir: string | undefined,
  action: string,
  op: (dir: string) => Promise<number>,
): Promise<number> {
  const dirs = await fleetDirs(command, dir);
  if (dirs.length === 1) return op(dirs[0]!);

  console.log(ansi.dim(`${action} ${dirs.length} beacons: ${dirs.map((d) => path.basename(d)).join(", ")}`));
  let failures = 0;
  for (const target of dirs) {
    console.log(frame(`${action}: ${path.basename(target)}`, [target]));
    const code = await op(target).catch((err) => {
      console.error(ansi.red(err instanceof Error ? err.message : String(err)));
      return 1;
    });
    if (code !== 0) failures += 1;
  }
  if (failures > 0) {
    console.log(ansi.red(`${failures} of ${dirs.length} beacons reported errors.`));
    return 1;
  }
  console.log(ansi.green(`All ${dirs.length} beacons OK.`));
  return 0;
}

/**
 * Print a non-blocking warning if the beacons `beacon up` is about to start
 * have a combined configured memory footprint that over-commits host RAM. Only
 * meaningful for the whole-fleet case (no --dir); a single target can't
 * over-commit beyond the per-beacon preflight check.
 */
async function warnIfFleetOverCommitsMemory(command: Command, dir: string | undefined): Promise<void> {
  const dirs = await fleetDirs(command, dir);
  if (dirs.length < 2) return;
  const beacons: { name: string; footprintMiB: number }[] = [];
  for (const target of dirs) {
    const env = await readProjectEnv(target).catch(() => new Map<string, string>());
    const name = env.get("BEACON_INSTANCE")?.trim() || path.basename(target);
    beacons.push({ name, footprintMiB: beaconFootprintMiB(env) });
  }
  const warning = fleetMemoryWarning(beacons, os.totalmem() / (1024 * 1024));
  if (warning) console.log(frame("Fleet memory over-commit", warning));
}

function ensureTrailingSlash(value: string) {
  return value.endsWith("/") ? value : `${value}/`;
}
