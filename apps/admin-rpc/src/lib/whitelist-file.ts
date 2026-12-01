// Reader for the server's `whitelist.json`. A Bedrock player whitelisted by
// Floodgate UUID before their first join is stored under the placeholder name
// "unknown" (Floodgate's `fwhitelist add <uuid>`), so the allowlist reconciler
// reads the file to confirm and remove Bedrock entries by UUID.

import { readServerJsonArray, type ServerJsonFileOpts } from "./server-json-file.js";

export type WhitelistEntry = { uuid: string; name: string };

// Entries with a UUID, or `null` when the file is unknown (callers fall back to
// name matching and skip UUID-based removals).
export function readServerWhitelist(
  opts: ServerJsonFileOpts = {},
): WhitelistEntry[] | null {
  const parsed = readServerJsonArray("whitelist.json", opts);
  return (
    parsed?.flatMap((entry): WhitelistEntry[] => {
      if (!entry || typeof entry !== "object") return [];
      const { uuid, name } = entry as Record<string, unknown>;
      return typeof uuid === "string"
        ? [{ uuid, name: typeof name === "string" ? name : "" }]
        : [];
    }) ?? null
  );
}
