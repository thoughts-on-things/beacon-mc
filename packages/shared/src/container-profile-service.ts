// The Minecraft container's host-level shape, captured at every recreate
// inspect and persisted so `lifecycle.recreate` can MATERIALIZE the container
// when it's gone (a `docker rm`, a half-finished compose teardown, a pruned
// stack). Without this, every settings edit dead-ends on "pre-recreate
// inspect failed" until someone runs compose by hand — the one remaining way
// compose stayed load-bearing after first boot.
//
// What's captured is exactly what the recreate's payload builder carries
// forward from the old container and what env derivation keeps as the base
// layer:
//
//   image        the currently-running image (re-resolved against the
//                loadout's version/loader at materialize time)
//   javaImage    the last itzg (Java) image, kept while the server runs
//                another runtime so a switch back returns to it
//   baseEnv      env entries OUTSIDE Beacon's managed namespace — the
//                compose-provided control plane (EULA, RCON_*) and any
//                operator extras. Everything else is derived from declared
//                state, so it is deliberately NOT captured.
//   labels       compose bookkeeping + the sh.beacon.managed marker
//   hostConfig   ports, mounts, restart policy, memory caps
//   networks     compose network attachments (name → aliases)
//   healthcheck  the container healthcheck definition
//
// First boot still belongs to compose: with no profile stored there is
// nothing trustworthy to materialize from, and the recreate says so.

import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { z } from "zod";

import { settings } from "./db/index.js";
import * as schema from "./db/index.js";

export type ContainerProfileDb = BetterSQLite3Database<typeof schema>;

const PROFILE_KEY = "mc.containerProfile";

const profileSchema = z.object({
  image: z.string().min(1),
  javaImage: z.string().min(1).optional(),
  baseEnv: z.array(z.string()),
  labels: z.record(z.string(), z.string()),
  hostConfig: z.record(z.string(), z.unknown()),
  networks: z.record(z.string(), z.unknown()),
  healthcheck: z.unknown().nullable(),
  capturedAt: z.number().int(),
});

export type ContainerHostProfile = z.infer<typeof profileSchema>;

export function getContainerHostProfile(
  db: ContainerProfileDb,
): ContainerHostProfile | null {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, PROFILE_KEY))
    .limit(1)
    .all()[0];
  if (!row) return null;
  try {
    const parsed = profileSchema.safeParse(JSON.parse(row.valueJson));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function setContainerHostProfile(
  db: ContainerProfileDb,
  profile: ContainerHostProfile,
): void {
  const json = JSON.stringify(profile);
  const exists =
    db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, PROFILE_KEY))
      .limit(1)
      .all().length > 0;
  if (exists) {
    db.update(settings)
      .set({ valueJson: json, updatedAt: new Date() })
      .where(eq(settings.key, PROFILE_KEY))
      .run();
  } else {
    db.insert(settings).values({ key: PROFILE_KEY, valueJson: json }).run();
  }
}
