import "server-only";

// Loopback hosts only. `0.0.0.0` is deliberately excluded: it is a wildcard
// bind address, not a loopback destination — an app bound to it is reachable on
// the host's real LAN/public IP, so treating it as "local" would let the debug
// menu (and its admin-session mint) engage on a publicly reachable server.
// Likewise `*.ts.net` is NOT here: unlike the Atlas dev bypass, Beacon's DEFAULT
// PRODUCTION exposure is a `*.ts.net` Tailscale Funnel host, so a tailnet host
// must not qualify as dev.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

// Log the refusal once per process so a misconfigured deploy is visible without
// spamming every render/action.
let publicHostNotified = false;

/**
 * Single gate for every dev-only affordance: the floating debug menu, its
 * server actions (which mint a full first-party session — including the
 * `dev-admin` persona), and the seed script.
 *
 * Two layers, BOTH required:
 *  1. `BEACON_DEBUG_MENU=1` — set exclusively by `scripts/beacon-dev.sh` (see
 *     `docker-compose.beacon-dev.yml`). Never set in production: neither the
 *     beacon CLI nor the release compose files propagate it.
 *  2. A loopback `PUBLIC_APP_URL` host — the hard guard. With the debug menu
 *     on, anyone who can reach this app could mint an admin session, so it must
 *     never engage on a publicly reachable host, flag or no flag. The host is
 *     read from `PUBLIC_APP_URL` (operator config), not the request `Host`
 *     header, so it can't be spoofed by a visitor.
 */
export function isDebugMode(): boolean {
  if (process.env.BEACON_DEBUG_MENU !== "1") return false;
  const host = appHost();
  if (host !== null && LOOPBACK_HOSTS.has(host)) return true;
  if (!publicHostNotified) {
    publicHostNotified = true;
    console.error(
      "[debug] BEACON_DEBUG_MENU=1 but PUBLIC_APP_URL host " +
        `(${host ?? "<unset>"}) is not loopback — REFUSING the debug menu and ` +
        "persona sign-in. Unset BEACON_DEBUG_MENU outside local dev.",
    );
  }
  return false;
}

function appHost(): string | null {
  const raw = process.env.PUBLIC_APP_URL?.trim();
  if (!raw) return null;
  try {
    const hostname = new URL(raw).hostname.toLowerCase();
    // Node keeps IPv6 brackets on `hostname` (e.g. "[::1]"); strip them so the
    // loopback set matches.
    return hostname.startsWith("[") && hostname.endsWith("]")
      ? hostname.slice(1, -1)
      : hostname;
  } catch {
    return null;
  }
}

export function assertDebugMode(): void {
  if (!isDebugMode()) {
    throw new Error(
      "debug surface invoked outside local-dev BEACON_DEBUG_MENU=1: refusing",
    );
  }
}
