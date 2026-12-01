// Minecraft Server List Ping (SLP): the unauthenticated status handshake a
// client makes before connecting, used to read a server's online state,
// version, MOTD, and player counts.
//
// This is the pure protocol primitive: it opens one TCP connection, performs
// the handshake + status exchange, and returns structured data. Callers layer
// their own concerns on top: admin-rpc adds caching + env defaults for the
// single local server; the Atlas pings operator-supplied addresses and so
// keeps the SSRF guard (`allowPrivateAddresses` defaults to off).

import net from "node:net";
import dns from "node:dns/promises";

/** Protocol version sent in the handshake. Any modern value works for status. */
const STATUS_PROTOCOL_VERSION = 765;
/** Java Edition's default port; mirrors `MINECRAFT_DEFAULT_PORT` in @beacon/shared. */
const DEFAULT_PORT = 25565;
const DEFAULT_TIMEOUT_MS = 2500;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface SamplePlayer {
  id?: string;
  name: string;
}

export interface PingOptions {
  /** Hostname or IP of the Minecraft server. */
  host: string;
  /**
   * TCP port. When omitted (and `host` is not an IP literal), the pinger
   * first looks up `_minecraft._tcp.<host>` SRV — same convention the
   * Minecraft Java client uses — and falls back to 25565 on no record.
   * Pass an explicit port to skip the SRV lookup, matching the client's
   * behavior of treating an explicit port as authoritative.
   */
  port?: number;
  /** Connection + response deadline in ms; defaults to 2500. */
  timeoutMs?: number;
  /**
   * When false (the default), the ping refuses to connect to an address that
   * resolves into a private, loopback, or link-local range: the SSRF guard
   * for pinging untrusted, operator-supplied addresses. admin-rpc pings its
   * own server on a private Docker network and sets this true.
   */
  allowPrivateAddresses?: boolean;
}

/** Structured result of a Server List Ping. */
export interface ServerListPingResult {
  /** True when the server answered with a valid status response. */
  reachable: boolean;
  /** Round-trip time to a valid response, or null when unreachable. */
  latencyMs: number | null;
  version: { name: string | null; protocol: number | null };
  /** Message of the day, flattened to plain text. */
  motd: string | null;
  players: {
    online: number | null;
    max: number | null;
    sample: SamplePlayer[];
  };
  /** Failure reason when `reachable` is false; null on success. */
  error: string | null;
}

const UNREACHABLE: Omit<ServerListPingResult, "error"> = {
  reachable: false,
  latencyMs: null,
  version: { name: null, protocol: null },
  motd: null,
  players: { online: null, max: null, sample: [] },
};

/**
 * Server-List-Ping a Minecraft server. Never throws: a failure (timeout,
 * refused connection, blocked private address, malformed response) comes back
 * as `{ reachable: false, error }`.
 *
 * When the caller doesn't pin a port, we follow the Java client's resolution
 * order: SRV first (`_minecraft._tcp.<host>`), then A on whatever target the
 * SRV picked (or on `host` itself with port 25565 when no SRV record
 * exists). This is why honest deploys that publish via SRV — e.g. a CNAME-y
 * `friends.beacon-mc.io` pointing at `friends.beacon-mc.io:25565` via SRV —
 * were being recorded as unreachable: we used to skip straight to A on the
 * user-typed host and probe whatever port the caller defaulted to, which is
 * not what the client does and not where the server is listening when SRV
 * redirects it.
 */
export async function pingMinecraftServer(
  opts: PingOptions,
): Promise<ServerListPingResult> {
  const host = opts.host;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const allowPrivate = opts.allowPrivateAddresses ?? false;
  const startedAt = Date.now();

  // Pick the (target host, target port) to connect to. An explicit port
  // disables SRV — matches the Java client's "explicit port wins"
  // convention. An IP literal skips DNS entirely.
  let targetHost = host;
  let targetPort: number;
  if (opts.port !== undefined) {
    targetPort = opts.port;
  } else if (isIpLiteral(host)) {
    targetPort = DEFAULT_PORT;
  } else {
    const srv = await lookupMinecraftSrv(host);
    if (srv) {
      targetHost = srv.host;
      targetPort = srv.port;
    } else {
      targetPort = DEFAULT_PORT;
    }
  }

  let address: string;
  try {
    address = await resolveAddress(targetHost, allowPrivate);
  } catch (err) {
    return { ...UNREACHABLE, error: errorMessage(err) };
  }

  try {
    // Connect to the vetted IP on the SRV-or-explicit port, but carry the
    // *original* hostname in the handshake so vhosted servers that route on
    // the user-typed name resolve correctly.
    const raw = await pingServerList({
      address,
      host,
      port: targetPort,
      timeoutMs,
    });
    return {
      reachable: true,
      latencyMs: Date.now() - startedAt,
      version: {
        name: stringOrNull(raw.version?.name),
        protocol: numberOrNull(raw.version?.protocol),
      },
      motd: descriptionToText(raw.description),
      players: {
        online: numberOrNull(raw.players?.online),
        max: numberOrNull(raw.players?.max),
        sample: samplePlayers(raw.players?.sample),
      },
      error: null,
    };
  } catch (err) {
    return { ...UNREACHABLE, error: errorMessage(err) };
  }
}

/**
 * Resolve `_minecraft._tcp.<host>` to a target (host, port). Returns null
 * when no SRV record exists or the lookup fails — every non-hit reason
 * collapses to "fall back to A + DEFAULT_PORT" by design, so the caller
 * never has to distinguish NXDOMAIN from a network blip from a typo.
 *
 * RFC 2782 says pick the lowest `priority`, then weighted-random among
 * equal priorities. Minecraft deployments almost universally publish a
 * single SRV record, so we keep this simple: lowest priority wins, ties
 * broken by Node's iteration order. We don't implement the weighted draw —
 * it would be invisible against single-record real-world data and the
 * weighting only matters across actively load-balanced backends, which
 * doesn't describe the home-server fleet that uses SRV here.
 */
async function lookupMinecraftSrv(
  host: string,
): Promise<{ host: string; port: number } | null> {
  let records;
  try {
    records = await dns.resolveSrv(`_minecraft._tcp.${host}`);
  } catch {
    return null;
  }
  if (!records.length) return null;
  const best = records.reduce((a, b) => (a.priority <= b.priority ? a : b));
  if (!best.name || !Number.isInteger(best.port) || best.port < 1 || best.port > 65535) {
    return null;
  }
  // Strip a trailing dot from the SRV target (the resolver sometimes
  // includes the FQDN root) so the downstream A lookup gets a bare name.
  const target = best.name.replace(/\.$/, "");
  return { host: target, port: best.port };
}

/**
 * Whether `value` looks like a literal IP address (v4 or v6) rather than a
 * DNS name. We use this to skip the SRV lookup: SRV under an IP literal is
 * a definitional no-op and just wastes a round-trip.
 */
function isIpLiteral(value: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return true;
  // A colon-bearing string with no dots is almost certainly an IPv6 literal.
  // (A real hostname can't contain a colon.)
  return value.includes(":");
}

/**
 * Resolve `host` to a single IP and reject it when it lands in a private range
 * (unless explicitly allowed). Resolving here: rather than letting
 * `net.createConnection` resolve implicitly: is what makes the SSRF check
 * effective: we see and vet the exact address before connecting to it.
 */
async function resolveAddress(
  host: string,
  allowPrivate: boolean,
): Promise<string> {
  const resolved = await dns.lookup(host, { all: true });
  const first = resolved[0];
  if (!first) throw new Error(`could not resolve ${host}`);
  if (!allowPrivate && isPrivateAddress(first.address)) {
    throw new Error(`refusing to ping private address ${first.address}`);
  }
  return first.address;
}

/**
 * Whether an IP literal is in a private, loopback, link-local, or otherwise
 * non-public range. Conservatively returns true for anything unparseable —
 * an address we can't classify should not be pinged.
 */
export function isPrivateAddress(ip: string): boolean {
  const v4 = parseIpv4(ip);
  if (v4) return isPrivateIpv4(v4);

  const lower = ip.toLowerCase().split("%")[0]!; // strip zone id
  // Anything that is neither IPv4 nor a colon-bearing IPv6 literal is
  // unparseable: treat it as unsafe rather than letting it through.
  if (!lower.includes(":")) return true;
  if (lower === "::1" || lower === "::") return true;
  // IPv4-mapped (::ffff:1.2.3.4) and IPv4-compatible: classify the v4 part.
  const mapped = lower.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) {
    const inner = parseIpv4(mapped[1]!);
    return inner ? isPrivateIpv4(inner) : true;
  }
  const head = parseInt(lower.split(":")[0] || "0", 16);
  if (Number.isNaN(head)) return true; // unparseable -> treat as unsafe
  if ((head & 0xfe00) === 0xfc00) return true; // fc00::/7  unique-local
  if ((head & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  return false;
}

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((p) => {
    if (!/^\d{1,3}$/.test(p)) return NaN;
    return Number(p);
  });
  if (octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) return null;
  return octets as [number, number, number, number];
}

function isPrivateIpv4([a, b]: [number, number, number, number]): boolean {
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

// --- raw protocol ----------------------------------------------------------

interface RawStatusResponse {
  version?: { name?: unknown; protocol?: unknown };
  players?: { max?: unknown; online?: unknown; sample?: unknown };
  description?: unknown;
}

function pingServerList(args: {
  address: string;
  host: string;
  port: number;
  timeoutMs: number;
}): Promise<RawStatusResponse> {
  const { address, host, port, timeoutMs } = args;
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: address, port });
    const chunks: Buffer[] = [];
    let settled = false;

    const timeout = setTimeout(() => {
      finish(new Error(`status ping timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    function finish(err: Error | null, value?: RawStatusResponse) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      socket.destroy();
      if (err) reject(err);
      else resolve(value ?? {});
    }

    socket.once("connect", () => {
      socket.write(handshakePacket(host, port));
      socket.write(statusRequestPacket());
    });
    socket.on("data", (chunk) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      let body: string | null;
      try {
        body = tryReadStatusResponse(Buffer.concat(chunks));
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      if (!body) return;
      try {
        finish(null, JSON.parse(body) as RawStatusResponse);
      } catch (err) {
        finish(new Error(`invalid status JSON: ${errorMessage(err)}`));
      }
    });
    socket.once("error", (err) => finish(err));
    socket.once("end", () => {
      if (!settled) finish(new Error("status ping ended before response"));
    });
  });
}

function handshakePacket(host: string, port: number): Buffer {
  const payload = Buffer.concat([
    writeVarInt(0),
    writeVarInt(STATUS_PROTOCOL_VERSION),
    writeString(host),
    writeUnsignedShort(port),
    writeVarInt(1),
  ]);
  return framePacket(payload);
}

function statusRequestPacket(): Buffer {
  return framePacket(writeVarInt(0));
}

function framePacket(payload: Buffer): Buffer {
  return Buffer.concat([writeVarInt(payload.length), payload]);
}

function tryReadStatusResponse(buffer: Buffer): string | null {
  const length = readVarInt(buffer, 0);
  if (!length) return null;
  const packetStart = length.nextOffset;
  const packetEnd = packetStart + length.value;
  if (buffer.length < packetEnd) return null;

  const packetId = readVarInt(buffer, packetStart);
  if (!packetId || packetId.value !== 0) {
    throw new Error("unexpected status packet id");
  }

  const jsonLength = readVarInt(buffer, packetId.nextOffset);
  if (!jsonLength) return null;
  const jsonStart = jsonLength.nextOffset;
  const jsonEnd = jsonStart + jsonLength.value;
  if (jsonEnd > packetEnd) throw new Error("status JSON exceeds packet length");
  return buffer.subarray(jsonStart, jsonEnd).toString("utf8");
}

function writeString(value: string): Buffer {
  const body = Buffer.from(value, "utf8");
  return Buffer.concat([writeVarInt(body.length), body]);
}

function writeUnsignedShort(value: number): Buffer {
  const buf = Buffer.allocUnsafe(2);
  buf.writeUInt16BE(value, 0);
  return buf;
}

export function writeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let current = value >>> 0;
  do {
    let temp = current & 0x7f;
    current >>>= 7;
    if (current !== 0) temp |= 0x80;
    bytes.push(temp);
  } while (current !== 0);
  return Buffer.from(bytes);
}

export function readVarInt(
  buffer: Buffer,
  offset: number,
): { value: number; nextOffset: number } | null {
  let value = 0;
  let position = 0;
  let currentOffset = offset;

  while (currentOffset < buffer.length) {
    const currentByte = buffer[currentOffset]!;
    value |= (currentByte & 0x7f) << (7 * position);
    currentOffset += 1;
    if ((currentByte & 0x80) === 0) {
      return { value, nextOffset: currentOffset };
    }
    position += 1;
    if (position > 5) throw new Error("VarInt is too large");
  }

  return null;
}

// --- response field coercion ----------------------------------------------

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Flatten a Minecraft chat-component MOTD (string or {text,extra}) to text. */
export function descriptionToText(value: unknown): string | null {
  const result = descriptionText(value).trim();
  return result || null;
}

function descriptionText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  const node = value as { text?: unknown; extra?: unknown };
  const text = typeof node.text === "string" ? node.text : "";
  const extra = Array.isArray(node.extra)
    ? node.extra.map(descriptionText).join("")
    : "";
  return `${text}${extra}`;
}

function samplePlayers(value: unknown): SamplePlayer[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const row = entry as { id?: unknown; name?: unknown };
    if (typeof row.name !== "string" || row.name.length === 0) return [];
    return [
      {
        name: row.name,
        ...(typeof row.id === "string" ? { id: row.id } : {}),
      },
    ];
  });
}

