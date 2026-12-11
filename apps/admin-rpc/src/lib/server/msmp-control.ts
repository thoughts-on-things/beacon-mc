// `ServerControl` over the Minecraft Server Management Protocol.
//
// MSMP manages the server's lists directly (`minecraft:allowlist/add`, …), so
// there is no command string to build and no reply text to parse. Two things
// differ from the console implementation:
//
//   - Lists are keyed by UUID. A player added without one gets a random UUID
//     on Pumpkin, which then never matches the real player at login, so every
//     add resolves the name to its Mojang UUID first.
//   - A mutation answers with the whole list, not with "already whitelisted".
//     The outcome is read by comparing the list before and after.

import {
  dashUuid,
  resolveMcIdentity,
} from "@thoughts-on-things/beacon-minecraft/mc-identity";
import type {
  ChangeOutcome,
  OnlinePlayers,
  ServerControl,
  TextComponent,
} from "./control.js";
import { plainText } from "./control.js";
import type { MsmpClient } from "./msmp-client.js";
import { assertCommandSafeIp, assertCommandSafePlayerName } from "./vanilla-control.js";

// MSMP's wire shapes (vanilla's schema; Pumpkin matches it).
type PlayerDto = { id?: string; name?: string };
type OperatorDto = { player: PlayerDto; permissionLevel?: number; bypassesPlayerLimit?: boolean };
type UserBanDto = { player: PlayerDto; reason?: string; source?: string };
type IpBanDto = { ip?: string; reason?: string; source?: string };
type ServerState = { started: boolean; players?: PlayerDto[] };

export type UuidLookup = (name: string) => Promise<string | null>;

const BAN_SOURCE = "Beacon";

// A name's UUID can change hands (names are released and reused), so a
// remembered lookup expires.
const UUID_LOOKUP_TTL_MS = 6 * 60 * 60_000;

/** Mojang profile lookup, remembered per process for a few hours. */
export function mojangUuidLookup(
  deps: { now?: () => number; resolve?: typeof resolveMcIdentity } = {},
): UuidLookup {
  const now = deps.now ?? Date.now;
  const resolve = deps.resolve ?? resolveMcIdentity;
  const known = new Map<string, { uuid: string; at: number }>();
  return async (name) => {
    const key = name.toLowerCase();
    const cached = known.get(key);
    if (cached && now() - cached.at < UUID_LOOKUP_TTL_MS) return cached.uuid;
    const identity = await resolve(name);
    if (identity.status !== "found") return null;
    known.set(key, { uuid: identity.uuid, at: now() });
    return identity.uuid;
  };
}

// What a list mutation sends (given the list as it stands), and how to tell
// from a list whether it holds.
type Mutation<E> = {
  params: (before: E[]) => Record<string, unknown>;
  present: (entries: E[]) => boolean;
};

export function createMsmpControl(
  client: MsmpClient,
  options: { lookupUuid?: UuidLookup } = {},
): ServerControl {
  const lookupUuid = options.lookupUuid ?? mojangUuidLookup();

  // Shared shape of every list mutation: skip the call when the list already
  // agrees, otherwise mutate and confirm against the list the server returns.
  async function mutateList<E>(spec: {
    list: string;
    method: string;
    prepare: () => Promise<Mutation<E> | ChangeOutcome>;
    wantPresent: boolean;
    done: string;
    already: string;
  }): Promise<ChangeOutcome> {
    const mutation = await spec.prepare();
    if ("status" in mutation) return mutation;
    const before = await client.request<E[]>(spec.list);
    if (mutation.present(before) === spec.wantPresent) {
      return { status: "unchanged", message: spec.already };
    }
    const after = await client.request<E[]>(spec.method, mutation.params(before));
    return mutation.present(after) === spec.wantPresent
      ? { status: "changed", message: spec.done }
      : { status: "rejected", message: `${spec.method} left the list unchanged` };
  }

  // An add goes by the player's real UUID, and only an entry carrying that
  // UUID counts as present: one with the right name but another UUID (added
  // by hand, or name-only) would never match the player at login, so it is
  // added again rather than reported as already there.
  const adding =
    <E>(name: string, entryPlayer: (entry: E) => PlayerDto | undefined, params: (player: PlayerDto) => Record<string, unknown>) =>
    async (): Promise<Mutation<E> | ChangeOutcome> => {
      assertCommandSafePlayerName(name);
      const uuid = await lookupUuid(name);
      if (!uuid) return { status: "rejected", message: `No Minecraft account named ${name}` };
      const player = { id: normalizeUuid(uuid), name };
      return {
        params: () => params(player),
        present: (entries) =>
          entries.some((entry) => {
            const listed = entryPlayer(entry);
            return listed?.id ? normalizeUuid(listed.id) === player.id : sameName(name, listed);
          }),
      };
    };

  // A removal takes every entry listed under the name, whatever its case.
  // The server matches a removal by UUID or exact name and drops one entry per
  // reference, so each listed entry is sent as it appears in the list.
  const removing =
    <E>(name: string, entryPlayer: (entry: E) => PlayerDto | undefined) =>
    async (): Promise<Mutation<E>> => {
      assertCommandSafePlayerName(name);
      const listed = (entries: E[]) =>
        entries.map(entryPlayer).filter((player): player is PlayerDto => sameName(name, player));
      return {
        params: (before) => ({ remove: listed(before) }),
        present: (entries) => listed(entries).length > 0,
      };
    };

  const systemMessage = async (message: TextComponent, receivingPlayers?: PlayerDto[]) => {
    await client.request("minecraft:server/system_message", {
      message: {
        message: { literal: plainText(message) },
        overlay: false,
        ...(receivingPlayers ? { receivingPlayers } : {}),
      },
    });
  };

  return {
    ping: async () => {
      await client.request<ServerState>("minecraft:server/status");
    },

    players: async () => {
      const [players, max] = await Promise.all([
        client.request<PlayerDto[]>("minecraft:players"),
        client.request<number>("minecraft:serversettings/max_players").catch(() => null),
      ]);
      const online: OnlinePlayers["players"] = players.flatMap((player) =>
        player.name ? [{ name: player.name, uuid: player.id ? normalizeUuid(player.id) : null }] : [],
      );
      return { online: online.length, max: typeof max === "number" ? max : null, players: online };
    },

    allowlist: {
      list: async () =>
        (await client.request<PlayerDto[]>("minecraft:allowlist")).flatMap((p) => (p.name ? [p.name] : [])),
      add: (name) =>
        mutateList<PlayerDto>({
          list: "minecraft:allowlist",
          method: "minecraft:allowlist/add",
          prepare: adding(name, (entry) => entry, (player) => ({ add: [player] })),
          wantPresent: true,
          done: `Added ${name} to the allowlist`,
          already: `${name} is already allowlisted`,
        }),
      remove: (name) =>
        mutateList<PlayerDto>({
          list: "minecraft:allowlist",
          method: "minecraft:allowlist/remove",
          prepare: removing(name, (entry) => entry),
          wantPresent: false,
          done: `Removed ${name} from the allowlist`,
          already: `${name} is not allowlisted`,
        }),
    },

    operators: {
      add: (name) =>
        mutateList<OperatorDto>({
          list: "minecraft:operators",
          method: "minecraft:operators/add",
          prepare: adding(name, (op) => op.player, (player) => ({ add: [{ player }] })),
          wantPresent: true,
          done: `Made ${name} a server operator`,
          already: `${name} is already an operator`,
        }),
      remove: (name) =>
        mutateList<OperatorDto>({
          list: "minecraft:operators",
          method: "minecraft:operators/remove",
          prepare: removing(name, (op) => op.player),
          wantPresent: false,
          done: `Made ${name} no longer a server operator`,
          already: `${name} is not an operator`,
        }),
    },

    bans: {
      ban: (name, reason) =>
        mutateList<UserBanDto>({
          list: "minecraft:bans",
          method: "minecraft:bans/add",
          prepare: adding(name, (ban) => ban.player, (player) => ({
            add: [{ player, source: BAN_SOURCE, ...reasonField(reason) }],
          })),
          wantPresent: true,
          done: `Banned ${name}`,
          already: `${name} is already banned`,
        }),
      pardon: (name) =>
        mutateList<UserBanDto>({
          list: "minecraft:bans",
          method: "minecraft:bans/remove",
          prepare: removing(name, (ban) => ban.player),
          wantPresent: false,
          done: `Unbanned ${name}`,
          already: `${name} isn't banned`,
        }),
      banIp: (ip, reason) =>
        mutateList<IpBanDto>({
          list: "minecraft:ip_bans",
          method: "minecraft:ip_bans/add",
          prepare: ipBan(ip, { add: [{ ip, source: BAN_SOURCE, ...reasonField(reason) }] }),
          wantPresent: true,
          done: `Banned IP ${ip}`,
          already: `${ip} is already banned`,
        }),
      pardonIp: (ip) =>
        mutateList<IpBanDto>({
          list: "minecraft:ip_bans",
          method: "minecraft:ip_bans/remove",
          prepare: ipBan(ip, { ip: [ip] }),
          wantPresent: false,
          done: `Unbanned IP ${ip}`,
          already: `${ip} isn't banned`,
        }),
    },

    broadcast: (message) => systemMessage(message),
    tell: async (player, message) => {
      assertCommandSafePlayerName(player);
      await systemMessage(message, [{ name: player }]);
    },
    save: async (options) => {
      await client.request("minecraft:server/save", { flush: options?.flush ?? false });
    },
    setAutosave: async (enabled) => {
      await client.request("minecraft:serversettings/autosave/set", { enable: enabled });
    },
  };
}

function sameName(name: string, player: PlayerDto | undefined): boolean {
  return player?.name?.toLowerCase() === name.toLowerCase();
}

function ipBan(ip: string, params: Record<string, unknown>) {
  return async (): Promise<Mutation<IpBanDto>> => {
    assertCommandSafeIp(ip);
    return { params: () => params, present: (entries) => entries.some((ban) => ban.ip === ip) };
  };
}

function reasonField(reason: string | undefined): { reason?: string } {
  const clean = (reason ?? "").replace(/[\x00-\x1f]+/g, " ").trim();
  return clean ? { reason: clean } : {};
}

function normalizeUuid(raw: string): string {
  const hex = raw.replace(/-/g, "").toLowerCase();
  return hex.length === 32 ? dashUuid(hex) : raw.toLowerCase();
}
