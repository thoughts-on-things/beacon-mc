// A server connection driven by a command stub, for tests. The control surface
// is the real vanilla implementation, so a test scripts the server's replies
// and exercises exactly the command building and reply parsing production
// runs.

import {
  consoleConnection,
  type CommandRunner,
  type ServerConnection,
} from "../lib/server/index.js";

export function fakeServer(run: CommandRunner): ServerConnection {
  return consoleConnection("rcon", {
    run,
    exclusive: (fn) => fn(run),
    close: async () => {},
  });
}
