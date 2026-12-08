// The typed management surface Beacon drives a Minecraft server through.
//
// Everything here maps onto what any server Beacon runs can do: read who is
// online, keep the allowlist / operators / bans in step with the dashboard,
// talk to players, and flush the world to disk. Callers never build command
// strings or parse replies for these; the implementation behind the interface
// owns that, so a runtime whose management channel is not a command console
// (the vanilla Management Protocol, say) plugs in without touching a caller.
//
// Every method rejects with `ServerUnavailableError` when the server cannot be
// reached. Mutations resolve with an outcome instead of throwing when the
// server answered but declined, because "already on the allowlist" and "no
// such player" are answers the reconcilers act on, not failures.

/** Minecraft's JSON text format (a "raw JSON text component"). */
export type TextComponent = string | TextComponentObject | readonly TextComponent[];

export type TextComponentObject = {
  text: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underlined?: boolean;
  clickEvent?: { action: "open_url" | "run_command" | "suggest_command" | "copy_to_clipboard"; value: string };
  hoverEvent?: { action: "show_text"; contents: TextComponent };
  extra?: readonly TextComponent[];
};

export type OnlinePlayer = {
  name: string;
  /** Dashed lower-case UUID, or null when the server didn't report one. */
  uuid: string | null;
};

export type OnlinePlayers = {
  /** Null when the server answered but its counts couldn't be read. */
  online: number | null;
  max: number | null;
  players: OnlinePlayer[];
};

/**
 * How the server answered a mutation:
 *   - `changed`   it did what was asked.
 *   - `unchanged` it was already that way (already allowlisted, not banned…).
 *   - `rejected`  it declined (unknown player, bad argument, missing command).
 * `message` is the server's own words, for logs and diagnostics.
 */
export type ChangeOutcome = {
  status: "changed" | "unchanged" | "rejected";
  message: string;
};

/** The text a component renders, without formatting: for channels that can
 *  only carry plain text (the Management Protocol's system messages). */
export function plainText(component: TextComponent): string {
  if (typeof component === "string") return component;
  if (Array.isArray(component)) {
    return (component as readonly TextComponent[]).map(plainText).join("");
  }
  const object = component as TextComponentObject;
  return object.text + (object.extra ? plainText(object.extra) : "");
}

/** True when the server ended up the way the caller asked, either way. */
export function converged(outcome: ChangeOutcome): boolean {
  return outcome.status !== "rejected";
}

export type ServerControl = {
  /** Resolves when the server is up and accepting management requests. */
  ping(): Promise<void>;
  /** Who is online. `uuids` asks for each player's UUID too, where the
   *  server can report it; otherwise every `uuid` is null. */
  players(options?: { uuids?: boolean }): Promise<OnlinePlayers>;
  allowlist: {
    list(): Promise<string[]>;
    add(name: string): Promise<ChangeOutcome>;
    remove(name: string): Promise<ChangeOutcome>;
  };
  operators: {
    add(name: string): Promise<ChangeOutcome>;
    remove(name: string): Promise<ChangeOutcome>;
  };
  bans: {
    ban(name: string, reason?: string): Promise<ChangeOutcome>;
    pardon(name: string): Promise<ChangeOutcome>;
    banIp(ip: string, reason?: string): Promise<ChangeOutcome>;
    pardonIp(ip: string): Promise<ChangeOutcome>;
  };
  /** A system message to every online player. Never echoed into the server
   *  log, so the chat ingester can't re-broadcast it to the web room. */
  broadcast(message: TextComponent): Promise<void>;
  /** A system message to one online player. */
  tell(player: string, message: TextComponent): Promise<void>;
  /** Write loaded chunks to disk. `flush` waits until the write completes. */
  save(options?: { flush?: boolean }): Promise<void>;
  /** Pause or resume the server's own periodic saves (snapshots pause them
   *  so the files they read stay still). */
  setAutosave(enabled: boolean): Promise<void>;
};
