import { defineVerb } from "./registry.js";
import {
  getOpReconciler,
  reconcileOpsOnce,
} from "../lib/op-reconciler.js";
import { readServerOps } from "../lib/ops-file.js";

// Triggers one coalesced run of the self-healing op reconciler. See
// op-reconciler.ts. Convergent and caller-input-free; admin-only because op
// state is sensitive. Falls back to a direct one-shot pass when the singleton
// isn't armed (e.g. in tests).
export const reconcile = defineVerb("ops.reconcile", async (_args, ctx) => {
  const reconciler = getOpReconciler();
  if (reconciler) return reconciler.trigger();
  return reconcileOpsOnce({ db: ctx.db });
});

// Reads the running server's current operator list from ops.json. `available:
// false` means the data dir isn't mounted or the file couldn't be read/parsed.
export const list = defineVerb("ops.list", async () => {
  const ops = readServerOps();
  if (ops === null) return { available: false, ops: [] };
  return {
    available: true,
    ops: ops.map((o) => ({ name: o.name, uuid: o.uuid, level: o.level })),
  };
});
