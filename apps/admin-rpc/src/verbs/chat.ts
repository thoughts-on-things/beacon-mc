import { RconUnavailableError, rconExecOrUnavailable } from "../lib/rcon.js";
import {
  getChatAnnouncerConfig,
  setChatAnnouncerConfig,
} from "@beacon/shared/chat-announcer-service";
import { defineVerb } from "./registry.js";

// Tests inject a stub to exercise the unavailable branch without standing up
// a real RCON. In prod this always points at the real RCON connection.
type RconExec = (command: string) => Promise<string>;
let rconExec: RconExec = rconExecOrUnavailable;

export function _setRconExecForTests(impl: RconExec): void {
  rconExec = impl;
}

export function _resetRconExecForTests(): void {
  rconExec = rconExecOrUnavailable;
}

// `[Web] <name>: <body>` rendered as a JSON `tellraw` payload to every
// online player. JSON-encoding each component neutralises quotes/backslashes
// in user input: that's the only injection surface on this path.
export function buildTellrawJson(args: {
  authorDisplayName: string;
  authorMcUsername: string | null;
  body: string;
}): string {
  const components = [
    { text: "[Web] ", color: "gray" },
    {
      text: `${args.authorDisplayName}`,
      color: args.authorMcUsername ? "green" : "aqua",
    },
    { text: ": ", color: "gray" },
    { text: args.body, color: "white" },
  ];
  return JSON.stringify(components);
}

export const bridgeSay = defineVerb(
  "chat.bridgeSay",
  async ({ body, authorDisplayName, authorMcUsername }) => {
    const payload = buildTellrawJson({ body, authorDisplayName, authorMcUsername });
    try {
      await rconExec(`tellraw @a ${payload}`);
      return { bridged: true };
    } catch (err) {
      if (err instanceof RconUnavailableError) {
        return { bridged: false, reason: "unavailable" as const };
      }
      // Anything else is a programming error: let the router 500/audit it.
      throw err;
    }
  },
);

export const announcerGet = defineVerb(
  "chat.announcer.get",
  async (_args, ctx) => getChatAnnouncerConfig(ctx.db),
);

export const announcerSet = defineVerb(
  "chat.announcer.set",
  async (args, ctx) => setChatAnnouncerConfig(ctx.db, args),
);
