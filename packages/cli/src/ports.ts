import net from "node:net";

export async function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.listen(port, "0.0.0.0", () => {
      server.close(() => resolve(true));
    });
  });
}

export async function findAvailablePort(start = 25565, attempts = 100): Promise<number> {
  for (let port = start; port < start + attempts && port <= 65535; port += 1) {
    if (await isPortAvailable(port)) return port;
  }
  throw new Error(`No available TCP port found from ${start} to ${Math.min(65535, start + attempts - 1)}.`);
}
