// `beacon config <export|validate|plan|apply|schema>` wiring. The work lives in
// ./config-as-code.ts; this file is flags, prompts, output and exit codes.

import { access, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { Command } from "commander";
import { CONFIG_SECTION_KEYS } from "@beacon/shared/config";
import { ansi, setColorEnabled } from "./ansi.js";
import {
  ConfigApiError,
  ConfigFileError,
  DEFAULT_CONFIG_FILE,
  configJsonSchemaText,
  createConfigClient,
  defaultSource,
  formatConfigYaml,
  loadConfigFile,
  maskReferencedValues,
  renderPlan,
  renderPlanMarkdown,
  resolveTarget,
  waitForOperation,
} from "./config-as-code.js";

type Deps = {
  projectEnv: (dir: string | undefined) => Promise<Map<string, string> | undefined>;
  setExitCode: (code: number) => void;
};

type TargetOptions = { dir?: string; noColor?: boolean; color?: boolean; url?: string; token?: string };
type FileOptions = TargetOptions & { file: string };

/** Exit code of `plan --detailed-exitcode` when the beacon differs from the file. */
export const PLAN_CHANGES_EXIT_CODE = 2;

export function registerConfigCommands(program: Command, deps: Deps): void {
  const config = program
    .command("config")
    .description("Manage this beacon from a beacon.yaml file (config as code)")
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  $ beacon config export                 # write beacon.yaml from the live beacon",
        "  $ beacon config plan                   # what applying beacon.yaml would change",
        "  $ beacon config apply                  # apply it (asks first; --yes in CI)",
        "",
        "Environment: BEACON_URL (default: PUBLIC_APP_URL from .env), BEACON_API_TOKEN.",
        "Docs: https://beacon-mc.io/docs/manage/config-as-code",
      ].join("\n"),
    );

  const target = (cmd: Command) =>
    cmd
      .option("--url <url>", "beacon URL (env BEACON_URL; default PUBLIC_APP_URL from .env)")
      .option("--token <token>", "API token (prefer env BEACON_API_TOKEN: flags show up in ps)")
      .option("--dir <path>", "beacon project directory, for PUBLIC_APP_URL")
      .option("--no-color", "disable ANSI color output");
  const withFile = (cmd: Command) =>
    target(cmd).option("-f, --file <path>", "config file", DEFAULT_CONFIG_FILE);

  const run = <T extends TargetOptions>(fn: (options: T) => Promise<number>) =>
    async (_options: T, command: Command) => {
      const options = command.optsWithGlobals() as T;
      if (options.color === false || options.noColor) setColorEnabled(false);
      deps.setExitCode(await fn(options).catch(reportError));
    };

  const client = async (options: TargetOptions) =>
    createConfigClient(
      resolveTarget({
        url: options.url,
        token: options.token,
        env: process.env,
        projectEnv: await deps.projectEnv(options.dir),
      }),
    );

  target(
    config
      .command("export")
      .description("Write the beacon's current configuration as beacon.yaml")
      .option("-o, --output <path>", "file to write, or - for stdout", DEFAULT_CONFIG_FILE)
      .option("--sections <list>", `comma-separated sections (${CONFIG_SECTION_KEYS.join(", ")})`)
      .option("--manage", "lock every exported section to the file (dashboard edits are refused)")
      .option("--name <name>", "metadata.name for the document")
      .option("--force", "overwrite an existing file"),
  ).action(
    run<TargetOptions & { output: string; sections?: string; manage?: boolean; name?: string; force?: boolean }>(
      async (options) => {
        const sections = options.sections?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
        const doc = await (await client(options)).export(sections);
        if (options.manage) doc.manage = Object.keys(doc.spec) as typeof doc.manage;
        if (options.name) doc.metadata = { name: options.name };
        const yaml = formatConfigYaml(doc);
        if (options.output === "-") {
          process.stdout.write(yaml);
          return 0;
        }
        if (!options.force && (await exists(options.output))) {
          throw new ConfigFileError(`${options.output} already exists. Pass --force to overwrite, or -o - for stdout.`);
        }
        await writeFile(options.output, yaml, "utf8");
        console.log(`${ansi.green("Wrote")} ${options.output} (${Object.keys(doc.spec).join(", ")}).`);
        console.log(ansi.dim(`Next: commit it, then \`beacon config plan\` shows nothing to change.`));
        if (!doc.manage?.length) {
          console.log(
            ansi.dim("Sections stay editable in the dashboard until you list them under `manage:` and apply."),
          );
        }
        return 0;
      },
    ),
  );

  withFile(
    config
      .command("validate")
      .description("Check beacon.yaml against the schema without contacting the beacon"),
  ).action(
    run<FileOptions>(async (options) => {
      const { config: doc } = await loadConfigFile(options.file);
      const sections = Object.keys(doc.spec);
      console.log(
        `${ansi.green("Valid:")} ${options.file}` +
          (sections.length ? ` (${sections.join(", ")})` : ansi.yellow(" declares no sections")),
      );
      return 0;
    }),
  );

  withFile(
    config
      .command("plan")
      .description("Show what applying beacon.yaml would change. Changes nothing.")
      .option("--json", "print the plan as JSON")
      .option("--markdown", "print the plan as Markdown (for PR comments and job summaries)")
      .option("--detailed-exitcode", `exit ${PLAN_CHANGES_EXIT_CODE} when there are changes, 0 when there are none`),
  ).action(
    run<FileOptions & { json?: boolean; markdown?: boolean; detailedExitcode?: boolean }>(async (options) => {
      const { config: doc, referenced } = await loadConfigFile(options.file);
      const plan = maskReferencedValues(await (await client(options)).plan(doc), doc, referenced);
      if (options.json) console.log(JSON.stringify(plan, null, 2));
      else if (options.markdown) console.log(renderPlanMarkdown(plan));
      else console.log(renderPlan(plan));
      return options.detailedExitcode && plan.hasChanges ? PLAN_CHANGES_EXIT_CODE : 0;
    }),
  );

  withFile(
    config
      .command("apply")
      .description("Apply beacon.yaml to the beacon")
      .option("-y, --yes", "apply without asking (required when not on a terminal)")
      .option("--no-wait", "return once started instead of following a server restart")
      .option("--source <text>", "where the file lives, shown in the dashboard (default: repo URL in CI)")
      .option("--timeout <seconds>", "how long to follow a restart", "900"),
  ).action(
    run<FileOptions & { yes?: boolean; wait: boolean; source?: string; timeout: string }>(async (options) => {
      const { config: doc, referenced } = await loadConfigFile(options.file);
      const api = await client(options);

      const plan = await api.plan(doc);
      console.log(renderPlan(maskReferencedValues(plan, doc, referenced)));
      if (!plan.hasChanges) return 0;
      if (!options.yes) {
        if (!process.stdin.isTTY) {
          throw new ConfigFileError("Not on a terminal: pass --yes to apply without a prompt.");
        }
        if (!(await confirm("Apply these changes?"))) {
          console.log("Nothing applied.");
          return 0;
        }
      }

      // The hash pins the apply to the plan just shown: if the beacon changed
      // in between, it refuses instead of applying something unreviewed.
      const result = await api.apply(doc, {
        source: options.source ?? defaultSource(options.file, process.env),
        planHash: plan.hash,
      });
      for (const warning of result.warnings) console.log(ansi.yellow(`warning: ${warning}`));
      if (result.operationIds.length === 0) {
        console.log(ansi.green("Applied."));
        return 0;
      }
      if (!options.wait) {
        console.log(ansi.green("Applied.") + ` The server restart continues in the background (${result.operationIds.join(", ")}).`);
        return 0;
      }
      const timeoutMs = Math.max(1, Number(options.timeout) || 900) * 1000;
      let failed = false;
      for (const id of result.operationIds) {
        console.log(ansi.dim(`Following ${id}...`));
        const op = await waitForOperation(api, id, { timeoutMs });
        if (op.status !== "succeeded") {
          failed = true;
          console.error(ansi.red(`Operation ${id} ${op.status}${op.errorMessage ? `: ${op.errorMessage}` : ""}`));
        }
      }
      if (failed) return 1;
      console.log(ansi.green("Applied. The server is back up."));
      return 0;
    }),
  );

  config
    .command("schema")
    .description("Print the beacon.yaml JSON Schema (for editors and CI linters)")
    .option("-o, --output <path>", "write to a file instead of stdout")
    .action(
      run<TargetOptions & { output?: string }>(async (options) => {
        const text = configJsonSchemaText();
        if (options.output) await writeFile(options.output, text, "utf8");
        else process.stdout.write(text);
        return 0;
      }),
    );
}

function reportError(err: unknown): number {
  if (err instanceof ConfigFileError || err instanceof ConfigApiError) {
    console.error(ansi.red(err.message));
    for (const issue of err.issues) console.error(ansi.red(`  - ${issue}`));
    if (err instanceof ConfigApiError && err.applied.length > 0) {
      console.error(
        ansi.yellow(`Already applied: ${err.applied.join(", ")}. Fix the error and apply again; applied sections show no changes.`),
      );
    }
    if (err instanceof ConfigApiError && err.status === 401) {
      console.error(ansi.dim("Create a token in the dashboard: Admin → Config as code."));
    }
    return 1;
  }
  throw err;
}

async function exists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false,
  );
}

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${question} Only "yes" applies: `);
    return answer.trim().toLowerCase() === "yes";
  } finally {
    rl.close();
  }
}
