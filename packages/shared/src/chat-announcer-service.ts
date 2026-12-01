import { z } from "zod";
import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { settings } from "./db/index.js";
import * as schema from "./db/index.js";

export type ChatAnnouncerDb = BetterSQLite3Database<typeof schema>;

const CHAT_ANNOUNCER_KEY = "chat.announcer";

export const CHAT_ANNOUNCER_INTERVAL_MIN = 5;
export const CHAT_ANNOUNCER_INTERVAL_MAX = 24 * 60;
export const CHAT_ANNOUNCER_MESSAGE_MAX = 240;

export const chatAnnouncerConfigSchema = z.object({
  enabled: z.boolean(),
  intervalMinutes: z
    .number()
    .int()
    .min(CHAT_ANNOUNCER_INTERVAL_MIN)
    .max(CHAT_ANNOUNCER_INTERVAL_MAX),
  message: z.string().trim().min(1).max(CHAT_ANNOUNCER_MESSAGE_MAX),
  // When on (and the in-game command system is enabled), the announcement
  // appends a "Type !help for commands" hint so players discover commands.
  announceCommands: z.boolean().default(true),
});

export type ChatAnnouncerConfig = z.infer<typeof chatAnnouncerConfigSchema>;

export const DEFAULT_CHAT_ANNOUNCER_CONFIG: ChatAnnouncerConfig = {
  enabled: true,
  intervalMinutes: 30,
  message:
    "{online}/{max} online · MC {version} · TPS {tps} · Dashboard: {url}",
  announceCommands: true,
};

export function getChatAnnouncerConfig(
  db: ChatAnnouncerDb,
): ChatAnnouncerConfig {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, CHAT_ANNOUNCER_KEY))
    .limit(1)
    .all()[0];
  if (!row) return DEFAULT_CHAT_ANNOUNCER_CONFIG;
  try {
    const parsed = chatAnnouncerConfigSchema.safeParse(JSON.parse(row.valueJson));
    return parsed.success ? parsed.data : DEFAULT_CHAT_ANNOUNCER_CONFIG;
  } catch {
    return DEFAULT_CHAT_ANNOUNCER_CONFIG;
  }
}

export function setChatAnnouncerConfig(
  db: ChatAnnouncerDb,
  config: ChatAnnouncerConfig,
): ChatAnnouncerConfig {
  const cleaned = chatAnnouncerConfigSchema.parse(config);
  const json = JSON.stringify(cleaned);
  const exists =
    db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, CHAT_ANNOUNCER_KEY))
      .limit(1)
      .all().length > 0;
  if (exists) {
    db.update(settings)
      .set({ valueJson: json, updatedAt: new Date() })
      .where(eq(settings.key, CHAT_ANNOUNCER_KEY))
      .run();
  } else {
    db.insert(settings).values({ key: CHAT_ANNOUNCER_KEY, valueJson: json }).run();
  }
  return cleaned;
}
