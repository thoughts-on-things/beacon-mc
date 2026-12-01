import type { z } from "zod";
import {
  verbs,
  type VerbInput,
  type VerbName,
  type VerbOutput,
} from "@beacon/shared/rpc";
import type { ResolvedCaller } from "../lib/authz.js";
import type { DB } from "../db/client.js";

export type VerbContext = {
  db: DB;
  caller: ResolvedCaller;
  requestId: string;
};

export type VerbHandler<V extends VerbName> = (
  args: VerbInput<V>,
  ctx: VerbContext,
) => Promise<VerbOutput<V>>;

export type RegisteredVerb<V extends VerbName = VerbName> = {
  name: V;
  spec: (typeof verbs)[V];
  handler: VerbHandler<V>;
};

export function defineVerb<V extends VerbName>(
  name: V,
  handler: VerbHandler<V>,
): RegisteredVerb<V> {
  return { name, spec: verbs[name], handler };
}

export class VerbRegistry {
  private readonly verbs = new Map<VerbName, RegisteredVerb>();

  register<V extends VerbName>(verb: RegisteredVerb<V>): void {
    if (this.verbs.has(verb.name)) {
      throw new Error(`duplicate verb registration: ${verb.name}`);
    }
    this.verbs.set(verb.name, verb as RegisteredVerb);
  }

  get(name: string): RegisteredVerb | undefined {
    return this.verbs.get(name as VerbName);
  }

  all(): readonly RegisteredVerb[] {
    return [...this.verbs.values()];
  }

  // Compile-time check that every verb in the contract has a handler.
  // Call once at boot; throws if any are missing.
  assertComplete(): void {
    const declared = Object.keys(verbs) as VerbName[];
    const missing = declared.filter((v) => !this.verbs.has(v));
    if (missing.length > 0) {
      throw new Error(
        `admin-rpc is missing handlers for: ${missing.join(", ")}`,
      );
    }
  }
}

// Re-export so verb modules import a single thing.
export type { VerbName, VerbInput, VerbOutput } from "@beacon/shared/rpc";
export type { z };
