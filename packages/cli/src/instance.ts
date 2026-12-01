import path from "node:path";

export type BeaconContainerNames = {
  minecraft: string;
  adminRpc: string;
  web: string;
  tailscale: string;
  caddy: string;
  atlas: string;
};

export function normalizeInstanceName(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/^\.+/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");

  return normalized || "beacon";
}

export function deriveInstanceName(dir: string): string {
  return normalizeInstanceName(path.basename(path.resolve(dir)));
}

/**
 * Return a normalized instance name not present in `taken`. Falls back to
 * numeric suffixes (`beacon-2`, `beacon-3`, …) so two deployment directories
 * never share a Docker project name, container names, or tailnet hostname.
 */
export function resolveUniqueInstanceName(desired: string, taken: ReadonlySet<string>): string {
  const base = normalizeInstanceName(desired);
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = normalizeInstanceName(`${base}-${n}`);
    if (!taken.has(candidate)) return candidate;
  }
  return base;
}

export function defaultTailscaleHostname(instanceName: string): string {
  return instanceName === "beacon" ? "mc" : instanceName;
}

export function containerNamesForInstance(instanceName: string): BeaconContainerNames {
  const name = normalizeInstanceName(instanceName);
  return {
    minecraft: `${name}-minecraft`,
    adminRpc: `${name}-admin-rpc`,
    web: `${name}-web`,
    tailscale: `${name}-tailscale`,
    caddy: `${name}-caddy`,
    atlas: `${name}-atlas`,
  };
}
