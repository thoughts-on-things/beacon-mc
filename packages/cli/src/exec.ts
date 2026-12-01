import { spawn } from "node:child_process";

export type CommandResult = {
  code: number;
  stdout: string;
  stderr: string;
  /** True when the command was killed by the `timeoutMs` deadline. */
  timedOut?: boolean;
};

// Grace between SIGTERM and SIGKILL when a timed-out child ignores the first.
const KILL_GRACE_MS = 10_000;

export async function commandExists(command: string) {
  const result = await run("sh", ["-c", `command -v ${shellQuote(command)} >/dev/null 2>&1`], {
    quiet: true,
  });
  return result.code === 0;
}

export function run(
  command: string,
  args: string[],
  opts: { cwd?: string; quiet?: boolean; timeoutMs?: number } = {},
) {
  return new Promise<CommandResult>((resolve) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      stdio: opts.quiet ? ["ignore", "pipe", "pipe"] : "inherit",
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    // A deadline so no child can wedge its caller forever (a stalled
    // `docker compose pull` used to hold the upgrade lock indefinitely).
    // SIGTERM first so docker can clean up; SIGKILL if it lingers.
    let killTimer: NodeJS.Timeout | null = null;
    const deadline =
      opts.timeoutMs != null && opts.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
            killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
            killTimer.unref();
          }, opts.timeoutMs)
        : null;
    deadline?.unref();

    if (opts.quiet) {
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
    }

    const finish = (result: CommandResult) => {
      if (deadline) clearTimeout(deadline);
      if (killTimer) clearTimeout(killTimer);
      resolve(result);
    };

    child.on("error", (err) => {
      finish({ code: 127, stdout, stderr: err.message });
    });
    child.on("close", (code) => {
      if (timedOut) {
        const note = `${command} timed out after ${Math.round((opts.timeoutMs ?? 0) / 1000)}s`;
        finish({
          // Never report success for a run we had to kill.
          code: code == null || code === 0 ? 124 : code,
          stdout,
          stderr: stderr ? `${stderr}\n${note}` : note,
          timedOut: true,
        });
        return;
      }
      finish({ code: code ?? 1, stdout, stderr });
    });
  });
}

export function runWithInput(command: string, args: string[], input: string, opts: { cwd?: string; quiet?: boolean } = {}) {
  return new Promise<CommandResult>((resolve) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      stdio: opts.quiet ? ["pipe", "pipe", "pipe"] : ["pipe", "inherit", "inherit"],
    });

    let stdout = "";
    let stderr = "";

    if (opts.quiet) {
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
    }

    child.on("error", (err) => {
      resolve({ code: 127, stdout, stderr: err.message });
    });
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });

    child.stdin!.end(input);
  });
}

function shellQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** First non-empty line of a string, trimmed. */
export function firstLine(value: string): string {
  return value.trim().split(/\r?\n/)[0]?.trim() ?? "";
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
