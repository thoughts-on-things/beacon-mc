import "server-only";

/** Vantage does not currently expose a server-rendered Chronicle image. */
export async function readChronicleMapImage(): Promise<Buffer | null> {
  return null;
}
