// The one error every server-control path speaks, whatever the transport.
//
// "Unavailable" means the Minecraft server could not be reached or went away
// mid-request: it is stopped, booting, restarting, or the connection dropped.
// Callers treat it as an expected state ("server offline, retry later"), never
// a bug. Anything else a transport throws (a wrong password, a timeout on a
// slow command) stays a plain error so it surfaces instead of hiding behind
// "offline".
export class ServerUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerUnavailableError";
  }
}
