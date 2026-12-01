import type { Config } from "drizzle-kit";

const dbPath = process.env.DB_PATH ?? "../../web-data/db.sqlite";

export default {
  schema: "../../packages/shared/src/db/index.ts",
  out: "./src/db/migrations",
  dialect: "sqlite",
  dbCredentials: { url: dbPath },
  strict: true,
  verbose: true,
} satisfies Config;
