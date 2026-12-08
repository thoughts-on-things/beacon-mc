import assert from "node:assert/strict";
import { test } from "node:test";
import { ServerUnavailableError } from "./errors.js";
import {
  createMsmpClient,
  MsmpRequestError,
  type MsmpEndpoint,
  type MsmpSocket,
} from "./msmp-client.js";

type Listener = (event: { data: unknown }) => void;

// A WebSocket stand-in the test drives by hand: `open()`, `answer()`, `drop()`.
class FakeSocket implements MsmpSocket {
  readyState = 0;
  sent: Array<{ id: number; method: string; params?: unknown }> = [];
  closed = false;
  private listeners = new Map<string, Listener[]>();

  constructor(readonly endpoint: MsmpEndpoint) {}

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.closed = true;
    this.drop();
  }

  open(): void {
    this.readyState = 1;
    this.emit("open");
  }
  answer(payload: object): void {
    this.emit("message", { data: JSON.stringify({ jsonrpc: "2.0", ...payload }) });
  }
  drop(): void {
    this.readyState = 3;
    this.emit("close");
  }
  private emit(type: string, event?: { data: unknown }): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event ?? { data: undefined });
  }
}

function harness(options: { timeoutMs?: number } = {}) {
  const sockets: FakeSocket[] = [];
  const client = createMsmpClient(() => ({ url: "ws://minecraft:25585/", secret: "s".repeat(40) }), {
    ...options,
    socket: (endpoint) => {
      const socket = new FakeSocket(endpoint);
      sockets.push(socket);
      queueMicrotask(() => socket.open());
      return socket;
    },
  });
  return { client, sockets };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("request sends a JSON-RPC call and resolves with its result", async () => {
  const { client, sockets } = harness();
  const pending = client.request("minecraft:allowlist/add", { add: [{ name: "Steve" }] });
  await tick();
  const [socket] = sockets;
  assert.equal(socket!.endpoint.secret.length, 40);
  assert.deepEqual(socket!.sent, [
    { jsonrpc: "2.0", id: 1, method: "minecraft:allowlist/add", params: { add: [{ name: "Steve" }] } },
  ]);
  socket!.answer({ id: 1, result: [{ name: "Steve" }] });
  assert.deepEqual(await pending, [{ name: "Steve" }]);
});

test("one socket carries concurrent requests, matched by id", async () => {
  const { client, sockets } = harness();
  const a = client.request("minecraft:players");
  const b = client.request("minecraft:allowlist");
  await tick();
  assert.equal(sockets.length, 1);
  sockets[0]!.answer({ id: 2, result: "second" });
  sockets[0]!.answer({ method: "minecraft:notification/players/joined", params: [] });
  sockets[0]!.answer({ id: 1, result: "first" });
  assert.equal(await a, "first");
  assert.equal(await b, "second");
});

test("a JSON-RPC error rejects with MsmpRequestError", async () => {
  const { client, sockets } = harness();
  const pending = client.request("minecraft:bans/add", { add: [] });
  await tick();
  sockets[0]!.answer({ id: 1, error: { code: -32602, message: "Invalid params", data: "bad uuid" } });
  await assert.rejects(pending, (err: unknown) => {
    assert.ok(err instanceof MsmpRequestError);
    assert.equal(err.code, -32602);
    assert.equal(err.message, "minecraft:bans/add: Invalid params: bad uuid");
    return true;
  });
});

test("a dropped socket fails in-flight calls as unavailable, and the next call reconnects", async () => {
  const { client, sockets } = harness();
  const pending = client.request("minecraft:server/status");
  await tick();
  sockets[0]!.drop();
  await assert.rejects(pending, ServerUnavailableError);

  const next = client.request("minecraft:server/status");
  await tick();
  assert.equal(sockets.length, 2);
  sockets[1]!.answer({ id: 2, result: { started: true } });
  assert.deepEqual(await next, { started: true });
});

test("a refused connection rejects as unavailable", async () => {
  const client = createMsmpClient(() => ({ url: "ws://x/", secret: "s" }), {
    socket: (endpoint) => {
      const socket = new FakeSocket(endpoint);
      queueMicrotask(() => socket.drop());
      return socket;
    },
  });
  await assert.rejects(client.request("minecraft:players"), ServerUnavailableError);
});

test("a missing endpoint (no secret yet) rejects as unavailable", async () => {
  const client = createMsmpClient(() => {
    throw new ServerUnavailableError("no management secret in pumpkin.toml yet");
  });
  await assert.rejects(client.request("minecraft:players"), /no management secret/);
});

test("an unanswered call times out as unavailable", async () => {
  const { client } = harness({ timeoutMs: 5 });
  // The client's timer doesn't hold the process open; this test must.
  const keepAlive = setTimeout(() => {}, 1_000);
  try {
    await assert.rejects(client.request("minecraft:players"), /no answer within 5ms/);
  } finally {
    clearTimeout(keepAlive);
  }
});

test("close fails pending calls and closes the socket", async () => {
  const { client, sockets } = harness();
  const pending = client.request("minecraft:players");
  await tick();
  await client.close();
  await assert.rejects(pending, ServerUnavailableError);
  assert.equal(sockets[0]!.closed, true);
});

test("a connection that never opens times out as unavailable and is closed", async () => {
  const sockets: FakeSocket[] = [];
  const client = createMsmpClient(() => ({ url: "ws://x/", secret: "s" }), {
    timeoutMs: 5,
    socket: (endpoint) => {
      const socket = new FakeSocket(endpoint);
      sockets.push(socket);
      return socket;
    },
  });
  const keepAlive = setTimeout(() => {}, 1_000);
  try {
    await assert.rejects(client.request("minecraft:players"), /no management connection within 5ms/);
    assert.equal(sockets[0]!.closed, true);
  } finally {
    clearTimeout(keepAlive);
  }
});
