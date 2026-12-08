import { gameServer } from "../lib/server/index.js";
import {
  getAllowlistReconciler,
  reconcileAllowlistOnce,
} from "../lib/allowlist-reconciler.js";
import { defineVerb } from "./registry.js";

// `add`/`remove` are low-level admin escape hatches for direct manipulation.
// Routine syncing is owned by the reconciler (`allowlist.reconcile`), which is
// the only thing the web app drives — operators never push individual names.

export const add = defineVerb("allowlist.add", async ({ mcUsername }) => {
  const { status, message } = await gameServer().control.allowlist.add(mcUsername);
  return { added: status === "changed", message };
});

export const remove = defineVerb(
  "allowlist.remove",
  async ({ mcUsername }) => {
    const { status, message } = await gameServer().control.allowlist.remove(mcUsername);
    return { removed: status === "changed", message };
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

// Reads the running server's allowlist.
export const list = defineVerb("allowlist.list", async () => ({
  names: await gameServer().control.allowlist.list(),
}));
