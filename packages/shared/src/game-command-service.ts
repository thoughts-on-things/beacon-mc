// Beacon's in-game chat-command system: configuration + operator-defined
// custom commands. Lives in shared so the admin-rpc dispatcher (the consumer)
// and the web admin UI (the editor) validate against one schema.
//
// Two settings rows back this (mirroring chat-announcer-service):
//   - `game.commands.config` → { enabled, prefix }
//   - `game.commands.custom` → { commands: CustomCommand[] }
//
// SECURITY MODEL for custom commands. An operator command is an RCON command
// *template* with `{placeholder}` holes, e.g. `tp {player} {dest}`. The
// operator authors the template — operators already hold unrestricted
// `console.execute`, so the literal text is trusted. The danger is the
// player-supplied values that fill the holes. Every parameter therefore
// declares a TYPE whose validated values are RCON-safe by construction: no
// spaces, quotes, newlines, or section signs can survive validation, so a
// player can never break out of a token and inject a second command. There is
// deliberately no free-text parameter type for templates.

import { z } from "zod";
import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { settings } from "./db/index.js";
import * as schema from "./db/index.js";

export type GameCommandDb = BetterSQLite3Database<typeof schema>;

const CONFIG_KEY = "game.commands.config";
const CUSTOM_KEY = "game.commands.custom";

// Names the built-in commands own. Custom commands may not shadow them, so a
// stable `!help`/`!wp` can never be hijacked by an operator typo or a hostile
// import. Keep in sync with the registered built-ins in admin-rpc.
export const BUILTIN_COMMAND_NAMES = ["help", "wp", "waypoint"] as const;

// The invoking player's own Minecraft username, available to every template
// and response without being declared as a parameter. It is itself a validated
// MC username (resolved from the chat line), so it is RCON-safe.
export const IMPLICIT_PLAYER_PLACEHOLDER = "player";

// --- Config ---------------------------------------------------------------

// Restrict the prefix to a short run of punctuation that players can type
// without a modifier and that won't collide with the leading `/` of a real
// Minecraft command. `!` is the default and what every example assumes.
export const GAME_COMMAND_PREFIX_MAX = 3;
const PREFIX_RE = /^[!#.$?~%^&*+=-]+$/;

export const gameCommandConfigSchema = z.object({
  enabled: z.boolean(),
  prefix: z
    .string()
    .min(1)
    .max(GAME_COMMAND_PREFIX_MAX)
    .regex(PREFIX_RE, "punctuation only (e.g. ! or ?)"),
});

export type GameCommandConfig = z.infer<typeof gameCommandConfigSchema>;

export const DEFAULT_GAME_COMMAND_CONFIG: GameCommandConfig = {
  enabled: true,
  prefix: "!",
};

// --- Parameters -----------------------------------------------------------

export const COMMAND_PARAM_TYPES = ["word", "int", "enum", "player"] as const;
export type CommandParamType = (typeof COMMAND_PARAM_TYPES)[number];

export const PARAM_NAME_MAX = 20;
export const PARAM_WORD_MAX = 64;
export const PARAM_ENUM_OPTIONS_MAX = 24;

// A parameter name: lowercase identifier, never the reserved `player`.
const paramNameSchema = z
  .string()
  .min(1)
  .max(PARAM_NAME_MAX)
  .regex(/^[a-z][a-z0-9_]*$/, "lowercase identifier (a-z, 0-9, _)")
  .refine((n) => n !== IMPLICIT_PLAYER_PLACEHOLDER, {
    message: `"${IMPLICIT_PLAYER_PLACEHOLDER}" is reserved`,
  });

// Values that are safe to splice into an RCON command as a single token:
// resource ids (`minecraft:diamond`), numbers, gamerule names. No whitespace,
// quotes, newlines, or `§`.
export const SAFE_VALUE_RE = /^[A-Za-z0-9_:.\-]+$/;
const safeWordSchema = z.string().min(1).max(PARAM_WORD_MAX).regex(SAFE_VALUE_RE);

const baseParam = {
  name: paramNameSchema,
  // Optional human label for the admin UI / usage text; defaults to the name.
  label: z.string().max(40).optional(),
  required: z.boolean().default(true),
};

export const commandParamSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("word"), ...baseParam }),
  z.object({
    type: z.literal("int"),
    ...baseParam,
    min: z.number().int().optional(),
    max: z.number().int().optional(),
  }),
  z.object({
    type: z.literal("enum"),
    ...baseParam,
    options: z.array(safeWordSchema).min(1).max(PARAM_ENUM_OPTIONS_MAX),
  }),
  z.object({ type: z.literal("player"), ...baseParam }),
]);

export type CommandParam = z.infer<typeof commandParamSchema>;

// --- Custom command -------------------------------------------------------

export const COMMAND_NAME_MAX = 24;
export const COMMAND_SUMMARY_MAX = 120;
export const COMMAND_TEMPLATE_MAX = 256;
export const COMMAND_RESPONSE_MAX = 160;
export const COMMAND_ALIASES_MAX = 5;
export const COMMAND_PARAMS_MAX = 6;

export const commandNameSchema = z
  .string()
  .min(1)
  .max(COMMAND_NAME_MAX)
  .regex(/^[a-z][a-z0-9_-]*$/, "lowercase (a-z, 0-9, -, _), starting with a letter");

const customCommandObject = z.object({
  name: commandNameSchema,
  aliases: z.array(commandNameSchema).max(COMMAND_ALIASES_MAX).default([]),
  summary: z.string().trim().min(1).max(COMMAND_SUMMARY_MAX),
  // The Beacon role a player must hold to run it. Anything that runs a server
  // command should stay admin-only unless the operator widens it deliberately.
  minRole: z.enum(["admin", "player"]),
  params: z.array(commandParamSchema).max(COMMAND_PARAMS_MAX).default([]),
  // RCON command run as the server console, with `{param}` / `{player}` holes.
  template: z.string().trim().min(1).max(COMMAND_TEMPLATE_MAX),
  // Optional confirmation tellraw'd to the invoker; may use the same holes.
  response: z.string().trim().max(COMMAND_RESPONSE_MAX).nullable().default(null),
  enabled: z.boolean().default(true),
});

// Pull `{name}` placeholders out of a template/response string.
export function extractPlaceholders(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\{([a-z][a-z0-9_]*)\}/g)) out.push(m[1]!);
  return out;
}

// Cross-field validation: every placeholder must resolve to a declared param
// (or the implicit `player`), param names must be unique, int bounds ordered,
// and the command must not collide with a built-in.
export const customCommandSchema = customCommandObject.superRefine((cmd, ctx) => {
  const names = cmd.params.map((p) => p.name);
  const seen = new Set<string>();
  for (const n of names) {
    if (seen.has(n)) {
      ctx.addIssue({ code: "custom", message: `duplicate parameter: ${n}`, path: ["params"] });
    }
    seen.add(n);
  }

  for (const p of cmd.params) {
    if (p.type === "int" && p.min !== undefined && p.max !== undefined && p.min > p.max) {
      ctx.addIssue({ code: "custom", message: `${p.name}: min must be ≤ max`, path: ["params"] });
    }
  }

  const declared = new Set<string>([...names, IMPLICIT_PLAYER_PLACEHOLDER]);
  const referenced = new Set<string>([
    ...extractPlaceholders(cmd.template),
    ...(cmd.response ? extractPlaceholders(cmd.response) : []),
  ]);
  for (const ref of referenced) {
    if (!declared.has(ref)) {
      ctx.addIssue({
        code: "custom",
        message: `{${ref}} is not a declared parameter`,
        path: ["template"],
      });
    }
  }

  const reserved = new Set<string>(BUILTIN_COMMAND_NAMES);
  for (const n of [cmd.name, ...cmd.aliases]) {
    if (reserved.has(n)) {
      ctx.addIssue({ code: "custom", message: `"${n}" is a built-in command`, path: ["name"] });
    }
  }
  if (cmd.aliases.includes(cmd.name)) {
    ctx.addIssue({ code: "custom", message: "alias repeats the name", path: ["aliases"] });
  }
});

export type CustomCommand = z.infer<typeof customCommandSchema>;

export const customCommandListSchema = z.object({
  commands: z.array(customCommandSchema).max(64).default([]),
});
export type CustomCommandList = z.infer<typeof customCommandListSchema>;

// Human-readable usage, e.g. `!give <item> <count>`. Required params render as
// `<name>`, optional ones as `[name]`. Shared by the admin UI and `!help`.
export function commandUsage(prefix: string, name: string, params: readonly CommandParam[]): string {
  const parts = params.map((p) => {
    const label = p.label ?? p.name;
    return p.required === false ? `[${label}]` : `<${label}>`;
  });
  return [`${prefix}${name}`, ...parts].join(" ");
}

// --- Persistence ----------------------------------------------------------

function readSettings<T>(
  db: GameCommandDb,
  key: string,
  schemaT: z.ZodType<T>,
  fallback: T,
): T {
  const row = db.select().from(settings).where(eq(settings.key, key)).limit(1).all()[0];
  if (!row) return fallback;
  try {
    const parsed = schemaT.safeParse(JSON.parse(row.valueJson));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

function writeSettings(db: GameCommandDb, key: string, value: unknown): void {
  const json = JSON.stringify(value);
  const exists =
    db.select({ key: settings.key }).from(settings).where(eq(settings.key, key)).limit(1).all()
      .length > 0;
  if (exists) {
    db.update(settings).set({ valueJson: json, updatedAt: new Date() }).where(eq(settings.key, key)).run();
  } else {
    db.insert(settings).values({ key, valueJson: json }).run();
  }
}

export function getGameCommandConfig(db: GameCommandDb): GameCommandConfig {
  return readSettings(db, CONFIG_KEY, gameCommandConfigSchema, DEFAULT_GAME_COMMAND_CONFIG);
}

export function setGameCommandConfig(db: GameCommandDb, config: GameCommandConfig): GameCommandConfig {
  const cleaned = gameCommandConfigSchema.parse(config);
  writeSettings(db, CONFIG_KEY, cleaned);
  return cleaned;
}

export function listCustomCommands(db: GameCommandDb): CustomCommand[] {
  return readSettings(db, CUSTOM_KEY, customCommandListSchema, { commands: [] }).commands;
}

// Add or replace a custom command (matched by name). Returns the new list.
// Throws (via zod) on an invalid definition or a name that collides with an
// existing command's alias.
export function upsertCustomCommand(db: GameCommandDb, raw: unknown): CustomCommand[] {
  const cmd = customCommandSchema.parse(raw);
  const existing = listCustomCommands(db).filter((c) => c.name !== cmd.name);

  // Reject an alias that another command already claims — first match wins at
  // dispatch, so silent shadowing would be a confusing footgun.
  const taken = new Map<string, string>();
  for (const c of existing) {
    for (const key of [c.name, ...c.aliases]) taken.set(key, c.name);
  }
  for (const key of [cmd.name, ...cmd.aliases]) {
    const owner = taken.get(key);
    if (owner) {
      throw new Error(`"${key}" is already used by command "${owner}"`);
    }
  }

  const next = [...existing, cmd].sort((a, b) => a.name.localeCompare(b.name));
  writeSettings(db, CUSTOM_KEY, { commands: next });
  return next;
}

export function deleteCustomCommand(db: GameCommandDb, name: string): CustomCommand[] {
  const next = listCustomCommands(db).filter((c) => c.name !== name);
  writeSettings(db, CUSTOM_KEY, { commands: next });
  return next;
}
