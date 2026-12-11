import {
  getConfigManaged,
  setConfigManaged,
} from "@beacon/shared/config-managed-service";
import { defineVerb } from "./registry.js";

export const managedGet = defineVerb("config.managed.get", async (_args, ctx) =>
  getConfigManaged(ctx.db),
);

export const managedSet = defineVerb("config.managed.set", async (args, ctx) =>
  setConfigManaged(ctx.db, {
    sections: args.sections,
    source: args.source,
    userId: ctx.caller.userId,
  }),
);
