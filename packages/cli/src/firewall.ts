import { ansi, frame } from "./ansi.js";
import { isCustomDomainProfile } from "./env.js";
import { commandExists, run } from "./exec.js";
import { readProjectEnv } from "./project.js";

const defaultGamePort = 25565;
const defaultVoicePort = 24454;
const defaultBedrockPort = 19132;

export type FirewallRule = {
  label: string;
  protocol: "tcp" | "udp";
  port: number;
};

export type FirewallOptions = {
  apply?: boolean;
  yes?: boolean;
};

// The inbound ports a beacon needs reachable. The Minecraft game port and the
// Simple Voice Chat and Bedrock crossplay UDP ports are always included: the
// compose file maps those from first boot (a dashboard toggle can't add them
// later), so we open them once here and voice / crossplay "just work" whenever
// they're enabled — no second firewall step. They're benign closed ports until
// then. Custom-domain
// deployments also terminate TLS on the host, so add 80/443.
export function firewallRulesForEnv(
  env: ReadonlyMap<string, string>,
): FirewallRule[] {
  const rules: FirewallRule[] = [
    {
      label: "Minecraft players",
      protocol: "tcp",
      port: readPort(
        env.get("MC_HOST_PORT") || env.get("MC_PUBLIC_PORT"),
        defaultGamePort,
      ),
    },
    {
      label: "Simple Voice Chat",
      protocol: "udp",
      port: readPort(env.get("MC_VOICE_HOST_PORT"), defaultVoicePort),
    },
    {
      label: "Bedrock crossplay",
      protocol: "udp",
      port: readPort(env.get("MC_BEDROCK_HOST_PORT"), defaultBedrockPort),
    },
  ];

  if (isCustomDomainProfile(env)) {
    rules.push(
      {
        label: "Dashboard HTTP / ACME",
        protocol: "tcp",
        port: readPort(env.get("BEACON_HTTP_PORT"), 80),
      },
      {
        label: "Dashboard HTTPS",
        protocol: "tcp",
        port: readPort(env.get("BEACON_HTTPS_PORT"), 443),
      },
    );
  }

  return dedupeRules(rules);
}

export async function firewall(
  dir: string,
  options: FirewallOptions = {},
): Promise<number> {
  const env = await readProjectEnv(dir);
  const rules = firewallRulesForEnv(env);

  if (!options.apply) {
    printFirewallPlan(dir, rules, { applying: false });
    return 0;
  }

  if (options.yes !== true) {
    printFirewallPlan(dir, rules, { applying: false });
    console.log();
    console.log(
      `${ansi.red("Refusing to change firewall rules without --yes.")} Run ${ansi.bold(
        buildApplyCommand(dir),
      )} after reviewing the plan.`,
    );
    return 1;
  }

  if (!(await commandExists("ufw"))) {
    printFirewallPlan(dir, rules, { applying: false });
    console.log();
    console.log(
      `${ansi.red("ufw was not found.")} Apply equivalent inbound rules with your host firewall (or cloud security group), or install ufw first.`,
    );
    return 1;
  }

  const results: Array<{
    label: string;
    spec: string;
    result: Awaited<ReturnType<typeof run>>;
  }> = [];

  // Allow SSH first so enabling ufw later never locks the operator out.
  const ufwCommand = process.getuid?.() === 0 ? "ufw" : "sudo";
  const ufwArgsPrefix = ufwCommand === "sudo" ? ["ufw"] : [];

  const ssh = await run(ufwCommand, [...ufwArgsPrefix, "allow", "OpenSSH"], {
    quiet: true,
  });
  results.push({ label: "Keep SSH reachable", spec: "OpenSSH", result: ssh });
  if (ssh.code !== 0) {
    return printFirewallResults(results);
  }

  for (const rule of rules) {
    const spec = ruleSpec(rule);
    const result = await run(ufwCommand, [...ufwArgsPrefix, "allow", spec], {
      quiet: true,
    });
    results.push({ label: rule.label, spec, result });
    if (result.code !== 0) break;
  }

  return printFirewallResults(results);
}

function printFirewallResults(
  results: Array<{
    label: string;
    spec: string;
    result: Awaited<ReturnType<typeof run>>;
  }>,
): number {
  const failed = results.find((item) => item.result.code !== 0);
  console.log(
    frame(failed ? "Beacon firewall failed" : "Beacon firewall updated", [
      ...results.map(({ label, spec, result }) => {
        const ok = result.code === 0;
        const detail = ok
          ? label
          : firstNonEmpty(result.stderr, result.stdout, `exit ${result.code}`);
        return `${ok ? ansi.green("ok") : ansi.red("fail")} ${ansi.bold(spec)} ${ansi.dim(detail)}`;
      }),
      "",
      `${ansi.bold("Cloud firewall")} add the same inbound rules in your provider's security group if it has one.`,
      `${ansi.bold("Voice")} a player who joins but can't hear anyone has a closed ${defaultVoicePort}/udp — check the cloud rule and any home router too.`,
    ]),
  );

  return failed ? failed.result.code || 1 : 0;
}

function printFirewallPlan(
  dir: string,
  rules: FirewallRule[],
  options: { applying: boolean },
): void {
  console.log(
    frame("Beacon firewall", [
      `${ansi.bold("Directory")} ${dir}`,
      `${ansi.bold("Mode")} ${options.applying ? "apply ufw rules" : "print only"}`,
      "",
      ansi.bold("Host firewall commands"),
      "sudo ufw allow OpenSSH       # keep SSH reachable before enabling ufw",
      ...rules.map(
        (rule) => `sudo ufw allow ${ruleSpec(rule).padEnd(10)} # ${rule.label}`,
      ),
      "",
      `${ansi.bold("Apply")} ${buildApplyCommand(dir)}`,
      `${ansi.bold("Cloud firewall")} add matching inbound rules in your provider console too.`,
    ]),
  );
}

function buildApplyCommand(dir: string): string {
  return `beacon firewall --apply --yes --dir ${shellArg(dir)}`;
}

function ruleSpec(rule: FirewallRule): string {
  return `${rule.port}/${rule.protocol}`;
}

function readPort(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535
    ? parsed
    : fallback;
}

function dedupeRules(rules: FirewallRule[]): FirewallRule[] {
  const seen = new Set<string>();
  return rules.filter((rule) => {
    const key = ruleSpec(rule);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function firstNonEmpty(...values: string[]): string {
  return values.map((value) => value.trim()).find(Boolean) ?? "";
}

function shellArg(value: string): string {
  return /^[A-Za-z0-9_./:-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", "'\\''")}'`;
}
