import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { RconError, type Rcon } from "rcon-client";
import { asUnavailable, registerLifecycleListeners } from "./rcon-console.js";
import { ServerUnavailableError } from "./errors.js";

// `EventEmitter` stands in for the rcon-client `Rcon` (which extends it); the
// cast keeps the helper's real signature while letting us drive events.
const asRcon = (e: EventEmitter): Pick<Rcon, "on"> =>
  e as unknown as Pick<Rcon, "on">;

// The persistent RCON connection to Minecraft resets whenever a lifecycle op
// stops/restarts the server. The cached connection must be dropped on that
// close so the next call reconnects (and, under smart-sleep, wakes Java).

test("a disconnect drops the connection so the next call reconnects", () => {
  const rcon = new EventEmitter();
  let closed = 0;
  registerLifecycleListeners(asRcon(rcon), () => {
    closed += 1;
  });

  rcon.emit("disconnect", new Error("ECONNRESET"));
  assert.equal(closed, 1, "the 'disconnect' event must trigger the close handler");
});

function thrown(fn: () => never): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  assert.fail("expected a throw");
}

test("connection-level RconErrors surface as ServerUnavailableError", () => {
  for (const code of ["CONNECTION_FAILED", "CONNECTION_LOST", "CLOSED"] as const) {
    const err = thrown(() => asUnavailable(new RconError(code, "gone")));
    assert.ok(err instanceof ServerUnavailableError, `${code} must map to unavailable`);
  }
});

test("auth failures and slow commands stay plain errors", () => {
  for (const code of ["AUTH_FAILED", "TIMEOUT"] as const) {
    const original = new RconError(code, "nope");
    assert.equal(thrown(() => asUnavailable(original)), original);
  }
});
