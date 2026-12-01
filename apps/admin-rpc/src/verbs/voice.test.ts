import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { user } from "@beacon/shared/db";
import {
  saveLoadout,
  setActiveLoadoutId,
  setAppliedLoadout,
  getLoadout,
  type Loadout,
} from "@beacon/shared/loadouts-service";
import {
  DEFAULT_VOICE_CHAT_SETTINGS,
  SIMPLE_VOICE_CHAT_SLUG,
  readVoiceChatSettings,
  upsertVoiceChatSettingsModConfig,
  type VoiceChatSettings,
} from "@beacon/shared/voice-chat";

import { runMigrations } from "../db/migrate.js";
import { createDb, type DB } from "../db/client.js";
import type { OperationsExecutor } from "../lib/operations-executor.js";
import {
  setExecutor,
  _resetExecutorForTests,
} from "../lib/operations-executor-singleton.js";
import type { VerbContext } from "./registry.js";
import { configure } from "./voice.js";

function withDb(): { db: DB; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "voice-configure-test-"));
  const dbPath = join(dir, "db.sqlite");
  runMigrations(dbPath);
  const db = createDb(dbPath);
  db.insert(user).values({ id: "admin-1", name: "Luis" }).run();
  return {
    db,
    cleanup: () => {
      // Close the SQLite handle before removing the dir: on Windows an open
      // file can't be unlinked, so a lingering connection makes rmSync throw
      // EPERM. retryDelay/maxRetries ride out any residual transient lock.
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

// A fake executor so the verb can be driven without spawning a real recreate.
// `isRunning` is controllable and `enqueue` only records the call.
type FakeExecutor = {
  exec: OperationsExecutor;
  setRunning: (running: boolean) => void;
  enqueueCalls: number;
};

function installFakeExecutor(): FakeExecutor {
  let running = false;
  let enqueueCalls = 0;
  const exec = {
    isRunning: () => running,
    enqueue: () => {
      enqueueCalls += 1;
      return { id: "op-test", alreadyRunning: false };
    },
  } as unknown as OperationsExecutor;
  _resetExecutorForTests();
  setExecutor(exec);
  return {
    exec,
    setRunning: (next) => {
      running = next;
    },
    get enqueueCalls() {
      return enqueueCalls;
    },
  } as FakeExecutor;
}

afterEach(() => {
  _resetExecutorForTests();
});

// Seed a voice-enabled active loadout + applied snapshot whose settings can
// diverge, mirroring a save whose recreate hasn't (or won't) land.
function seedVoiceLoadout(
  db: DB,
  opts: {
    desired: VoiceChatSettings;
    applied: VoiceChatSettings;
    withVoiceMod?: boolean;
  },
): Loadout {
  const modsEnv = (opts.withVoiceMod ?? true)
    ? `${SIMPLE_VOICE_CHAT_SLUG}:test-version`
    : "";
  const loadout = saveLoadout(db, {
    name: "Active",
    description: null,
    worldName: "world",
    env: { TYPE: "FABRIC", VERSION: "1.21.1" },
    modsEnv,
    createdByUserId: "admin-1",
    modConfig: upsertVoiceChatSettingsModConfig([], opts.desired),
  });
  setActiveLoadoutId(db, loadout.id);
  // The applied snapshot is a separate copy — it carries the settings that
  // actually booted, which may lag the active loadout's desired settings.
  setAppliedLoadout(db, {
    ...loadout,
    modConfig: upsertVoiceChatSettingsModConfig([], opts.applied),
  });
  return loadout;
}

const CUSTOM: VoiceChatSettings = {
  ...DEFAULT_VOICE_CHAT_SETTINGS,
  maxVoiceDistance: 64,
};

// Finding 1: when desired already equals the form but the applied snapshot
// lags (a prior recreate failed / was canceled), configure must re-enqueue the
// recreate rather than report a no-op — otherwise the "Restart pending" state
// can never be flushed.
test("configure re-enqueues a pending apply when desired matches but applied lags", async () => {
  const { db, cleanup } = withDb();
  const fake = installFakeExecutor();
  try {
    seedVoiceLoadout(db, { desired: CUSTOM, applied: DEFAULT_VOICE_CHAT_SETTINGS });

    const result = await configure.handler({ settings: CUSTOM }, ctx(db));

    assert.equal(result.changed, true);
    assert.equal(result.operationId, "op-test");
    assert.equal(result.alreadyRunning, false);
    assert.equal(fake.enqueueCalls, 1);
  } finally {
    cleanup();
  }
});

// Finding 2: a recreate finalizes by snapshotting the active loadout as
// applied. Mutating the loadout while one runs would record the new settings
// as applied over the old booted config. Configure must bail before mutating.
test("configure bails without mutating when a recreate is already running", async () => {
  const { db, cleanup } = withDb();
  const fake = installFakeExecutor();
  try {
    const loadout = seedVoiceLoadout(db, {
      desired: DEFAULT_VOICE_CHAT_SETTINGS,
      applied: DEFAULT_VOICE_CHAT_SETTINGS,
    });
    fake.setRunning(true);

    const result = await configure.handler({ settings: CUSTOM }, ctx(db));

    assert.equal(result.changed, false);
    assert.equal(result.operationId, null);
    assert.equal(result.alreadyRunning, true);
    assert.equal(fake.enqueueCalls, 0);
    // Desired state untouched: the loadout still holds the pre-edit settings.
    const after = readVoiceChatSettings(getLoadout(db, loadout.id)?.modConfig);
    assert.equal(after.settings.maxVoiceDistance, DEFAULT_VOICE_CHAT_SETTINGS.maxVoiceDistance);
  } finally {
    cleanup();
  }
});

// A genuine no-op: desired and applied both already match the form.
test("configure no-ops when desired and applied both match the form", async () => {
  const { db, cleanup } = withDb();
  const fake = installFakeExecutor();
  try {
    seedVoiceLoadout(db, {
      desired: DEFAULT_VOICE_CHAT_SETTINGS,
      applied: DEFAULT_VOICE_CHAT_SETTINGS,
    });

    const result = await configure.handler(
      { settings: DEFAULT_VOICE_CHAT_SETTINGS },
      ctx(db),
    );

    assert.equal(result.changed, false);
    assert.equal(result.operationId, null);
    assert.equal(result.alreadyRunning, false);
    assert.equal(fake.enqueueCalls, 0);
  } finally {
    cleanup();
  }
});

// Voice off: settings are stored for the next enable, no recreate enqueued.
test("configure stores settings without a recreate when voice is off", async () => {
  const { db, cleanup } = withDb();
  const fake = installFakeExecutor();
  try {
    const loadout = seedVoiceLoadout(db, {
      desired: DEFAULT_VOICE_CHAT_SETTINGS,
      applied: DEFAULT_VOICE_CHAT_SETTINGS,
      withVoiceMod: false,
    });

    const result = await configure.handler({ settings: CUSTOM }, ctx(db));

    assert.equal(result.changed, true);
    assert.equal(result.operationId, null);
    assert.equal(result.alreadyRunning, false);
    assert.equal(fake.enqueueCalls, 0);
    // The settings are persisted to the loadout for the next enable.
    const after = readVoiceChatSettings(getLoadout(db, loadout.id)?.modConfig);
    assert.equal(after.settings.maxVoiceDistance, CUSTOM.maxVoiceDistance);
  } finally {
    cleanup();
  }
});
