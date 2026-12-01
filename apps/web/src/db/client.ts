import "server-only";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "@beacon/shared/db";
import { applySqlitePragmas } from "@beacon/shared/db/pragmas";

type Drizzle = ReturnType<typeof drizzle<typeof schema>>;

declare global {
  var __mcDb: Drizzle | undefined;
}

function open(): Drizzle {
  const dbPath = process.env.DB_PATH;
  if (!dbPath) throw new Error("DB_PATH must be set");
  const sqlite = new Database(dbPath);
  applySqlitePragmas(sqlite);
  return drizzle(sqlite, { schema });
}

// Proxy defers init until first DB property access. Keeps build-time
// page-data collection from instantiating sqlite (no /data dir at build time).
export const db: Drizzle = new Proxy({} as Drizzle, {
  get(_target, prop, receiver) {
    if (!globalThis.__mcDb) globalThis.__mcDb = open();
    return Reflect.get(globalThis.__mcDb, prop, receiver);
  },
});
