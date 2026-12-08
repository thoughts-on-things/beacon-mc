// The game console: a raw command channel to the running Minecraft server.
//
// Beacon reaches the server two ways, and keeps them apart on purpose:
//
//   - `ServerControl` (control.ts) is the typed management surface — players,
//     allowlist, operators, bans, broadcasts, saves. Every caller that needs
//     one of those goes through it, so a runtime whose management channel is
//     not a command console can implement it natively.
//   - `GameConsole` (this file) runs an arbitrary command and returns the
//     server's reply. It exists for the things only a console can do: the
//     operator's web console, `data get` reads for the live map and player
//     vitals, loader extensions such as Paper's `tps` or spark, and custom
//     chat commands.
//
// One console holds one connection, and every command on it is serialized.
// That is more than socket hygiene: the operator console reads a command's
// output back out of `latest.log`, and another command's output landing in
// that window would be misattributed to the operator. `exclusive` hands a
// caller the whole console for such a window.

export type CommandRunner = (command: string) => Promise<string>;

export type GameConsole = {
  /** Run one command and resolve with the server's reply. Rejects with
   *  `ServerUnavailableError` when the server cannot be reached. */
  run: CommandRunner;
  /** Run `fn` with the console to itself: no other command interleaves until
   *  it settles. `run` inside `fn` must be the one passed in — the console's
   *  own `run` would wait on the lock `fn` is holding. */
  exclusive<T>(fn: (run: CommandRunner) => Promise<T>): Promise<T>;
  /** Drop the connection. The next command reconnects. */
  close(): Promise<void>;
};
