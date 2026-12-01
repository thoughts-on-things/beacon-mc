"use server";

import { revalidatePath } from "next/cache";
import {
  customCommandSchema,
  gameCommandConfigSchema,
  type CustomCommand,
  type GameCommandConfig,
} from "@beacon/shared/game-command-service";
import { requireAdmin } from "../auth-guards";
import { rpc } from "../rpc";
import { actionErrorMessage as errorMessage } from "./_shared";

export type GameConfigResult =
  | { ok: true; config: GameCommandConfig }
  | { ok: false; error: string };

export type CustomCommandsResult =
  | { ok: true; custom: CustomCommand[] }
  | { ok: false; error: string };

const CONFIG_PATH = "/admin/server/config";

export async function saveGameCommandConfig(
  config: GameCommandConfig,
): Promise<GameConfigResult> {
  const me = await requireAdmin();
  const parsed = gameCommandConfigSchema.safeParse(config);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid configuration." };
  }
  try {
    const saved = await rpc.call("game.config.set", parsed.data, {
      userId: me.session.user.id,
      requestId: crypto.randomUUID(),
    });
    revalidatePath(CONFIG_PATH);
    return { ok: true, config: saved };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function upsertGameCommand(raw: unknown): Promise<CustomCommandsResult> {
  const me = await requireAdmin();
  const parsed = customCommandSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid command." };
  }
  try {
    const res = await rpc.call("game.commands.upsert", parsed.data, {
      userId: me.session.user.id,
      requestId: crypto.randomUUID(),
    });
    revalidatePath(CONFIG_PATH);
    return { ok: true, custom: res.custom };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function deleteGameCommand(name: string): Promise<CustomCommandsResult> {
  const me = await requireAdmin();
  try {
    const res = await rpc.call("game.commands.delete", { name }, {
      userId: me.session.user.id,
      requestId: crypto.randomUUID(),
    });
    revalidatePath(CONFIG_PATH);
    return { ok: true, custom: res.custom };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}
