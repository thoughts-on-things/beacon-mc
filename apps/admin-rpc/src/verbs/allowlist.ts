import { rconExecOrUnavailable } from "../lib/rcon.js";
import {
  getAllowlistReconciler,
  reconcileAllowlistOnce,
} from "../lib/allowlist-reconciler.js";
import { defineVerb } from "./registry.js";

// Tests inject a stub; in prod this always points at the real RCON connection.
type RconExec = (command: string) => Promise<string>;
let rconExec: RconExec = rconExecOrUnavailable;
export function _setRconExecForTests(impl: RconExec): void {
  rconExec = impl;
}
export function _resetRconExecForTests(): void {
  rconExec = rconExecOrUnavailable;
}

// Mojang's wire format for the server-side allowlist is the legacy
// `whitelist` command/keyword. Our public verbs and UI talk about the
// allowlist; we only spell it the old way when crossing the RCON boundary.
//
// `add`/`remove` are low-level admin escape hatches for direct manipulation.
// Routine syncing is owned by the reconciler (`allowlist.reconcile`), which is
// the only thing the web app drives — operators never push individual names.

// A Minecraft name reaching the RCON wire is interpolated into a command
// string, so it must never carry whitespace or command separators. The RPC zod
// schema already enforces `^[A-Za-z0-9_]+$`, but we re-assert it at the
// injection boundary: if the schema is ever loosened, this keeps `whitelist add
// foo; stop` from becoming a command-injection vector.
const MC_USERNAME = /^[A-Za-z0-9_]{1,16}$/;
function assertMcUsername(name: string): void {
  if (!MC_USERNAME.test(name)) {
    throw new Error(`invalid minecraft username: ${JSON.stringify(name)}`);
  }
}

export const add = defineVerb("allowlist.add", async ({ mcUsername }) => {
  assertMcUsername(mcUsername);
  const reply = await rconExec(`whitelist add ${mcUsername}`);
  // Paper replies "Added <name> to the whitelist" or
  // "Player is already whitelisted": both are success-equivalent.
  const added = /added/i.test(reply);
  return { added, rconReply: reply };
});

export const remove = defineVerb(
  "allowlist.remove",
  async ({ mcUsername }) => {
    assertMcUsername(mcUsername);
    const reply = await rconExec(`whitelist remove ${mcUsername}`);
    const removed = /removed/i.test(reply);
    return { removed, rconReply: reply };
  },
);

// Triggers one coalesced run of the self-healing reconciler. See
// allowlist-reconciler.ts. Convergent and caller-input-free, so it is safe for
// any approved user to invoke (ROLES_ALL). Falls back to a direct one-shot pass
// if the singleton isn't armed (e.g. in tests).
export const reconcile = defineVerb("allowlist.reconcile", async (_args, ctx) => {
  const reconciler = getAllowlistReconciler();
  if (reconciler) return reconciler.trigger();
  return reconcileAllowlistOnce({ db: ctx.db });
});

// Reads the current server allowlist via RCON. Paper replies with
// `There are N whitelisted player(s): a, b, c` or `There are no whitelisted players`.
export const list = defineVerb("allowlist.list", async () => {
  const reply = await rconExec("whitelist list");
  const colon = reply.indexOf(":");
  if (colon < 0 || /no whitelisted/i.test(reply)) {
    return { names: [], rconReply: reply };
  }
  const names = reply
    .slice(colon + 1)
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return { names, rconReply: reply };
});
