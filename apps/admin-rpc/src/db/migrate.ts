import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

export function runMigrations(dbPath: string): void {
  mkdirSync(dirname(dbPath), { recursive: true });

  const here = dirname(fileURLToPath(import.meta.url));
  const migrationsFolder = resolve(here, "migrations");

  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite);

  console.log(`[migrate] applying migrations from ${migrationsFolder}`);
  console.log(`[migrate] target: ${dbPath}`);
  migrate(db, { migrationsFolder });
  sqlite.close();
  console.log("[migrate] done");
}

// Allow `pnpm db:migrate` / `tsx src/db/migrate.ts` to run standalone.
const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const dbPath = process.env.DB_PATH ?? "/data/db.sqlite";
  runMigrations(dbPath);
}
