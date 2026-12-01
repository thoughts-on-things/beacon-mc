// Shared constants + pure helpers for the live operator console.
//
// Dependency-free on purpose: this module is imported by the web *client*
// console component (for inline confirmations and "Beacon-managed" hints) as
// well as server code, so it must not pull in node/db/react.

// Upper bound on a single console command. Generous — some commands (large
// `tellraw`/`give` NBT, `data merge`) are long — but bounded so a single
// command can't be used to push a huge RCON payload.
export const CONSOLE_COMMAND_MAX = 1000;

// The leading token of a command, lowercased, with any leading slash AND any
// `namespace:` prefix stripped. `/say hi`, `say hi`, and `minecraft:say hi` all
// resolve to `say`. Normalising the namespace is load-bearing for safety: the
// `/help` harvest surfaces namespaced forms like `minecraft:stop` / `bukkit:op`,
// and without this they'd dodge the dangerous-command confirmation and the
// Beacon-managed warning that key off the bare verb.
export function consoleCommandVerb(raw: string): string {
  const trimmed = raw.trim().replace(/^\//, "");
  const firstSpace = trimmed.search(/\s/);
  const head = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
  const colon = head.indexOf(":");
  const bare = colon === -1 ? head : head.slice(colon + 1);
  return bare.toLowerCase();
}

// Commands whose effect is owned by one of Beacon's convergent reconcilers, so
// running them raw from the console is a footgun: Beacon will revert the change
// on its next tick. The console surfaces this inline rather than blocking it —
// it's a true console — so an operator can still do it, but knows the managed
// flow (the People page) is the durable path.
const MANAGED_COMMANDS: Record<string, string> = {
  op: "Operators are managed from the People page — the op sync will revert manual op/deop on its next pass.",
  deop: "Operators are managed from the People page — the op sync will revert manual op/deop on its next pass.",
  whitelist:
    "The allowlist is managed from the People page — the allowlist sync reconciles manual whitelist edits.",
};

// Commands disruptive or destructive enough that the console asks for a
// confirmation before sending them. Not a denylist — nothing is blocked — just
// the set that gets a "are you sure" so a fat-fingered `stop` doesn't take the
// server down without a beat. `stop`/`restart` also fight the lifecycle
// operations runtime, so they carry an extra nudge toward the Server page.
const DANGEROUS_COMMANDS = new Set([
  "stop",
  "restart",
  "kick",
  "ban",
  "ban-ip",
  "pardon",
  "pardon-ip",
  "op",
  "deop",
  "whitelist",
  "save-off",
]);

const LIFECYCLE_COMMANDS = new Set(["stop", "restart"]);

export type ConsoleCommandClassification = {
  verb: string;
  // Non-null when the command targets reconciler-owned state. Carries the
  // human hint to show inline.
  managedNote: string | null;
  // True when the console should confirm before sending.
  dangerous: boolean;
  // True when the command bypasses the lifecycle operations runtime (stop /
  // restart): worth steering to the Server page instead.
  lifecycle: boolean;
};

export function classifyConsoleCommand(raw: string): ConsoleCommandClassification {
  const verb = consoleCommandVerb(raw);
  return {
    verb,
    managedNote: MANAGED_COMMANDS[verb] ?? null,
    dangerous: DANGEROUS_COMMANDS.has(verb),
    lifecycle: LIFECYCLE_COMMANDS.has(verb),
  };
}
