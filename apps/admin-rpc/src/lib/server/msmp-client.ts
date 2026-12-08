// A client for the Minecraft Server Management Protocol (MSMP): JSON-RPC 2.0
// over a WebSocket, authenticated with a bearer secret. Vanilla 26.x and
// Pumpkin both speak it; Beacon uses it for runtimes without RCON.
//
// One socket per client, opened on first request and reopened on the next
// request after it drops (the server restarting under a long-lived admin-rpc is
// routine). A request that can't reach the server, or whose socket closes
// before the answer, rejects with `ServerUnavailableError`, like the RCON
// console. A JSON-RPC error answer rejects with `MsmpRequestError`: the server
// was reached and declined.

import { ServerUnavailableError } from "./errors.js";

export type MsmpEndpoint = { url: string; secret: string };

/** The slice of the WHATWG WebSocket the client uses, so tests can fake it. */
export type MsmpSocket = {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: "open" | "close" | "error", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
};

export type MsmpSocketFactory = (endpoint: MsmpEndpoint) => MsmpSocket;

export type MsmpClient = {
  request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  close(): Promise<void>;
};

export class MsmpRequestError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    message: string,
  ) {
    super(`${method}: ${message}`);
    this.name = "MsmpRequestError";
  }
}

const OPEN = 1;
const DEFAULT_TIMEOUT_MS = 10_000;

// Node's WebSocket (undici) takes request headers as a non-standard init
// option; MSMP wants the secret as `Authorization: Bearer`, which a browser
// WebSocket could only send through the `Sec-WebSocket-Protocol` dance.
const defaultSocket: MsmpSocketFactory = ({ url, secret }) =>
  new (WebSocket as unknown as new (
    url: string,
    init: { headers: Record<string, string> },
  ) => MsmpSocket)(url, { headers: { Authorization: `Bearer ${secret}` } });

type Pending = {
  method: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
};

type RpcAnswer = {
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: string };
};

export function createMsmpClient(
  endpoint: () => MsmpEndpoint,
  options: { socket?: MsmpSocketFactory; timeoutMs?: number } = {},
): MsmpClient {
  const openSocket = options.socket ?? defaultSocket;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let connecting: Promise<MsmpSocket> | null = null;

  const failAll = (why: string) => {
    for (const [id, call] of pending) {
      clearTimeout(call.timer);
      call.reject(new ServerUnavailableError(`${call.method}: ${why}`));
      pending.delete(id);
    }
  };

  const onMessage = (data: unknown) => {
    let answer: RpcAnswer;
    try {
      answer = JSON.parse(String(data)) as RpcAnswer;
    } catch {
      return;
    }
    // Notifications (joins, saves, allowlist changes) carry no id. Nothing
    // subscribes to them yet.
    if (typeof answer.id !== "number") return;
    const call = pending.get(answer.id);
    if (!call) return;
    pending.delete(answer.id);
    clearTimeout(call.timer);
    if (answer.error) {
      const detail = answer.error.data ? `${answer.error.message}: ${answer.error.data}` : answer.error.message;
      call.reject(new MsmpRequestError(call.method, answer.error.code ?? 0, detail ?? "request failed"));
    } else {
      call.resolve(answer.result);
    }
  };

  const connect = (): Promise<MsmpSocket> => {
    connecting ??= new Promise<MsmpSocket>((resolve, reject) => {
      let socket: MsmpSocket;
      try {
        socket = openSocket(endpoint());
      } catch (err) {
        connecting = null;
        reject(new ServerUnavailableError(`management connection failed: ${errorText(err)}`));
        return;
      }
      let opened = false;
      // The per-request timer only starts once the socket is open, so a stalled
      // connect or handshake (a server mid-boot, a paused container) needs its
      // own, or every caller would wait on it together.
      const connectTimer = setTimeout(() => {
        connecting = null;
        reject(new ServerUnavailableError(`Minecraft server unreachable: no management connection within ${timeoutMs}ms`));
        socket.close();
      }, timeoutMs);
      connectTimer.unref?.();
      socket.addEventListener("open", () => {
        opened = true;
        clearTimeout(connectTimer);
        resolve(socket);
      });
      socket.addEventListener("message", (event) => onMessage(event.data));
      // `error` is always followed by `close`; settle everything on close.
      socket.addEventListener("error", () => {});
      socket.addEventListener("close", () => {
        clearTimeout(connectTimer);
        connecting = null;
        if (!opened) {
          reject(new ServerUnavailableError("Minecraft server unreachable: management connection refused"));
        }
        failAll("management connection closed");
      });
    });
    return connecting;
  };

  return {
    async request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      const socket = await connect();
      if (socket.readyState !== OPEN) {
        throw new ServerUnavailableError(`${method}: management connection closed`);
      }
      const id = nextId++;
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new ServerUnavailableError(`${method}: no answer within ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref?.();
        pending.set(id, { method, resolve: resolve as (value: unknown) => void, reject, timer });
        socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }));
      });
    },
    async close() {
      const current = connecting;
      connecting = null;
      failAll("management connection closed");
      if (current) (await current.catch(() => null))?.close();
    },
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
