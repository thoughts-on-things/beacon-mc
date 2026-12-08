import {
  gameServer,
  ServerUnavailableError,
  type TextComponentObject,
} from "../lib/server/index.js";
import {
  getChatAnnouncerConfig,
  setChatAnnouncerConfig,
} from "@beacon/shared/chat-announcer-service";
import { defineVerb } from "./registry.js";

// `[Web] <name>: <body>` as a JSON text component. Each piece is its own text
// node, so quotes and backslashes in user input stay data: that's the only
// injection surface on this path.
export function webChatMessage(args: {
  authorDisplayName: string;
  authorMcUsername: string | null;
  body: string;
}): TextComponentObject[] {
  return [
    { text: "[Web] ", color: "gray" },
    {
      text: args.authorDisplayName,
      color: args.authorMcUsername ? "green" : "aqua",
    },
    { text: ": ", color: "gray" },
    { text: args.body, color: "white" },
  ];
}

export const bridgeSay = defineVerb(
  "chat.bridgeSay",
  async ({ body, authorDisplayName, authorMcUsername }) => {
    try {
      await gameServer().control.broadcast(
        webChatMessage({ body, authorDisplayName, authorMcUsername }),
      );
      return { bridged: true };
    } catch (err) {
      if (err instanceof ServerUnavailableError) {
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
