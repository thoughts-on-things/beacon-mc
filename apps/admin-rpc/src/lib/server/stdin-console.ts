// A game console that types commands into the server process's stdin, for
// runtimes with no RCON (Pumpkin). admin-rpc already owns the Docker socket, so
// it attaches to the container (`POST /containers/{id}/attach?stdin=1`, the
// same stream `docker attach` uses) and writes the command line.
//
// The server answers on stdout and in `latest.log`, not to the writer, so
// `run` resolves with an empty reply. The live console feed shows the output,
// and callers that need to read a reply gate on the `commandReplies`
// capability instead.

import http from "node:http";
import type { GameConsole } from "./console.js";
import { ServerUnavailableError } from "./errors.js";
import { createSerialLock } from "./serial-lock.js";

export type StdinWriter = (line: string) => Promise<void>;

const ATTACH_TIMEOUT_MS = 5_000;

/** Writes one line to a container's stdin over the Docker socket. */
export function dockerStdinWriter(options: {
  containerName: string;
  socketPath?: string;
}): StdinWriter {
  const socketPath = options.socketPath ?? "/var/run/docker.sock";
  const path =
    `/containers/${encodeURIComponent(options.containerName)}/attach` +
    "?stream=1&stdin=1";
  return (line) =>
    new Promise<void>((resolve, reject) => {
      const req = http.request({
        socketPath,
        path,
        method: "POST",
        headers: { Host: "localhost", Connection: "Upgrade", Upgrade: "tcp" },
        timeout: ATTACH_TIMEOUT_MS,
      });
      const fail = (why: string) =>
        reject(new ServerUnavailableError(`Minecraft server unreachable: ${why}`));
      req.on("upgrade", (_res, socket) => {
        socket.end(`${line}\n`, () => resolve());
        socket.on("error", (err) => fail(err.message));
      });
      req.on("response", (res) => {
        res.resume();
        fail(`attach returned HTTP ${res.statusCode}`);
      });
      req.on("timeout", () => req.destroy(new Error("attach timed out")));
      req.on("error", (err) => fail(err.message));
      req.end();
    });
}

export function createStdinConsole(write: StdinWriter): GameConsole {
  const lock = createSerialLock();
  const send = async (command: string): Promise<string> => {
    // One command per line, and nothing the terminal would act on: the
    // container has a TTY, so a newline would start a second command, ^C would
    // reach the server as SIGINT, ^D as end of input, and escape sequences
    // its line editor. Every control character becomes a space.
    const line = command.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
    if (line) await write(line);
    return "";
  };
  return {
    run: (command) => lock(() => send(command)),
    exclusive: (fn) => lock(() => fn(send)),
    close: async () => {},
  };
}
