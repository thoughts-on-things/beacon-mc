import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { BEDROCK_CROSSPLAY_ENV_KEY } from "@beacon/shared/bedrock-crossplay";
import { user } from "@beacon/shared/db";
import {
  saveLoadout,
  setActiveLoadoutId,
  setAppliedLoadout,
} from "@beacon/shared/loadouts-service";

import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import type { OperationsExecutor } from "../lib/operations-executor.js";
import {
  setExecutor,
  _resetExecutorForTests,
} from "../lib/operations-executor-singleton.js";
import type { VerbContext } from "./registry.js";
import { apply, get } from "./bedrock.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "bedrock-verb-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  db.insert(user).values({ id: "admin-1", name: "Luis" }).run();
  return {
    db,
    cleanup: () => {
      db.$client.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

function ctx(db: DB): VerbContext {
  return {
    db,
    caller: { userId: "admin-1", role: "admin", status: "approved" },
    requestId: "test-request",
  };
}

type Enqueued = { kind: string; args: { envOverrides?: Record<string, string> } };

function installFakeExecutor(): Enqueued[] {
  const calls: Enqueued[] = [];
  const exec = {
    isRunning: () => false,
    enqueue: (kind: string, args: Enqueued["args"]) => {
      calls.push({ kind, args });
      return { id: "op-test", alreadyRunning: false };
    },
  } as unknown as OperationsExecutor;
  _resetExecutorForTests();
  setExecutor(exec);
  return calls;
}

afterEach(() => {
  _resetExecutorForTests();
});

function seedLoadout(
  db: DB,
  env: Record<string, string>,
  appliedEnv: Record<string, string> = env,
): void {
  const loadout = saveLoadout(db, {
    name: "Active",
    description: null,
    worldName: "world",
    env,
    modsEnv: "",
    createdByUserId: "admin-1",
  });
  setActiveLoadoutId(db, loadout.id);
  setAppliedLoadout(db, { ...loadout, env: appliedEnv });
}

test("get reports desired vs applied crossplay and loader support", async () => {
  const { db, cleanup } = withDb();
  installFakeExecutor();
  try {
    seedLoadout(
      db,
      { TYPE: "PAPER", VERSION: "26.3", [BEDROCK_CROSSPLAY_ENV_KEY]: "TRUE" },
      { TYPE: "PAPER", VERSION: "26.3" },
    );
    const state = await get.handler({}, ctx(db));
    assert.equal(state.enabled, true);
    assert.equal(state.applied, false);
    assert.equal(state.compatible, true);
    assert.equal(state.reason, null);
    assert.equal(state.internalPort, 19132);
  } finally {
    cleanup();
  }
});

test("get marks non-Paper loaders incompatible", async () => {
  const { db, cleanup } = withDb();
  installFakeExecutor();
  try {
    seedLoadout(db, { TYPE: "FABRIC", VERSION: "26.3" });
    const state = await get.handler({}, ctx(db));
    assert.equal(state.compatible, false);
    assert.match(state.reason ?? "", /Paper or Purpur/);
  } finally {
    cleanup();
  }
});

test("apply enqueues a recreate that sets the pseudo-key", async () => {
  const { db, cleanup } = withDb();
  const calls = installFakeExecutor();
  try {
    seedLoadout(db, { TYPE: "PAPER", VERSION: "26.3" });
    const result = await apply.handler({ enabled: true }, ctx(db));
    assert.deepEqual(result, {
      changed: true,
      operationId: "op-test",
      alreadyRunning: false,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.kind, "lifecycle.recreate");
    assert.deepEqual(calls[0]?.args.envOverrides, {
      [BEDROCK_CROSSPLAY_ENV_KEY]: "TRUE",
    });
  } finally {
    cleanup();
  }
});

test("apply off clears the pseudo-key with an empty override", async () => {
  const { db, cleanup } = withDb();
  const calls = installFakeExecutor();
  try {
    seedLoadout(db, {
      TYPE: "PAPER",
      VERSION: "26.3",
      [BEDROCK_CROSSPLAY_ENV_KEY]: "TRUE",
    });
    await apply.handler({ enabled: false }, ctx(db));
    assert.deepEqual(calls[0]?.args.envOverrides, {
      [BEDROCK_CROSSPLAY_ENV_KEY]: "",
    });
  } finally {
    cleanup();
  }
});

test("apply is a no-op when already in the requested state", async () => {
  const { db, cleanup } = withDb();
  const calls = installFakeExecutor();
  try {
    seedLoadout(db, { TYPE: "PAPER", VERSION: "26.3" });
    const result = await apply.handler({ enabled: false }, ctx(db));
    assert.equal(result.changed, false);
    assert.equal(calls.length, 0);
  } finally {
    cleanup();
  }
});

test("apply refuses to enable on an unsupported loader but allows turning it off", async () => {
  const { db, cleanup } = withDb();
  const calls = installFakeExecutor();
  try {
    seedLoadout(db, { TYPE: "FABRIC", VERSION: "26.3" });
    await assert.rejects(apply.handler({ enabled: true }, ctx(db)), /Paper or Purpur/);
    assert.equal(calls.length, 0);
  } finally {
    cleanup();
  }
});

test("apply refuses to enable on a Minecraft version Geyser doesn't support", async () => {
  const { db, cleanup } = withDb();
  const calls = installFakeExecutor();
  try {
    seedLoadout(db, { TYPE: "PAPER", VERSION: "1.21.4" });
    await assert.rejects(apply.handler({ enabled: true }, ctx(db)), /26\.3 or newer/);
    assert.equal(calls.length, 0);
    const state = await get.handler({}, ctx(db));
    assert.equal(state.compatible, false);
    assert.equal(state.loaderLabel, "Paper 1.21.4");
  } finally {
    cleanup();
  }
});
