import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "@beacon/shared/db";
import { applySqlitePragmas } from "@beacon/shared/db/pragmas";

export type DB = ReturnType<typeof createDb>;

export function createDb(dbPath: string) {
  const sqlite = new Database(dbPath);
  applySqlitePragmas(sqlite);
  return drizzle(sqlite, { schema });
}
