import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_VOICE_CHAT_SETTINGS,
  SIMPLE_VOICE_CHAT_PORT,
  VOICE_CHAT_CONFIG_PATH,
  buildVoiceChatServerConfig,
  hasSimpleVoiceChat,
  readVoiceChatSettings,
  serializeVoiceChatServerProperties,
  upsertVoiceChatSettingsModConfig,
  voiceChatSettingsEqual,
  voiceChatSettingsToProperties,
} from "./voice-chat.js";

test("hasSimpleVoiceChat detects the slug in a MODRINTH_PROJECTS value", () => {
  assert.equal(hasSimpleVoiceChat("simple-voice-chat:abc,vantage:def"), true);
  assert.equal(hasSimpleVoiceChat("Simple-Voice-Chat"), true); // case-insensitive
  assert.equal(hasSimpleVoiceChat("vantage:def,worldedit"), false);
  assert.equal(hasSimpleVoiceChat(""), false);
  assert.equal(hasSimpleVoiceChat(null), false);
});

test("buildVoiceChatServerConfig defaults to the SVC port and auto voice_host", () => {
  const config = buildVoiceChatServerConfig({});
  assert.equal(config.port, SIMPLE_VOICE_CHAT_PORT);
  assert.equal(config.bindAddress, "*");
  // No public host known: leave voice_host empty so SVC auto-detects it.
  assert.equal(config.voiceHost, "");
});

test("buildVoiceChatServerConfig keeps voice_host empty for a matched 1:1 port", () => {
  const config = buildVoiceChatServerConfig({
    port: SIMPLE_VOICE_CHAT_PORT,
    publicPort: SIMPLE_VOICE_CHAT_PORT,
  });
  assert.equal(config.voiceHost, "");
});

test("buildVoiceChatServerConfig writes a port-only voice_host when the published port differs", () => {
  // Multi-Beacon host: SVC binds 24454 inside the container but the host
  // publishes it on 24460. Auto-detect would announce 24454 and clients would
  // dial the wrong port — the port-only voice_host fixes that while keeping the
  // host auto-detected from the player's game connection.
  const config = buildVoiceChatServerConfig({
    port: SIMPLE_VOICE_CHAT_PORT,
    publicPort: 24460,
  });
  assert.equal(config.voiceHost, "24460");
});

test("buildVoiceChatServerConfig pins voice_host to host:port when a host is set", () => {
  const config = buildVoiceChatServerConfig({
    publicHost: "play.example.com",
    publicPort: 24460,
  });
  assert.equal(config.voiceHost, "play.example.com:24460");
});

test("buildVoiceChatServerConfig falls back to the bind port when publicPort is absent", () => {
  const config = buildVoiceChatServerConfig({ publicHost: "mc.example.com" });
  assert.equal(config.voiceHost, `mc.example.com:${SIMPLE_VOICE_CHAT_PORT}`);
});

test("buildVoiceChatServerConfig rejects out-of-range ports", () => {
  assert.equal(buildVoiceChatServerConfig({ port: 0 }).port, SIMPLE_VOICE_CHAT_PORT);
  assert.equal(
    buildVoiceChatServerConfig({ port: 70000 }).port,
    SIMPLE_VOICE_CHAT_PORT,
  );
  assert.equal(buildVoiceChatServerConfig({ port: 24500 }).port, 24500);
});

test("serializeVoiceChatServerProperties emits the managed keys", () => {
  const out = serializeVoiceChatServerProperties(
    buildVoiceChatServerConfig({ publicHost: "h", publicPort: 24454 }),
  );
  assert.match(out, /^# Managed by Beacon/m);
  assert.match(out, /^port=24454$/m);
  assert.match(out, /^bind_address=\*$/m);
  assert.match(out, /^voice_host=h:24454$/m);
});

test("readVoiceChatSettings returns defaults when no dashboard config exists", () => {
  const out = readVoiceChatSettings([]);
  assert.equal(out.configured, false);
  assert.deepEqual(out.settings, DEFAULT_VOICE_CHAT_SETTINGS);
});

test("upsertVoiceChatSettingsModConfig stores the typed SVC settings file", () => {
  const settings = {
    ...DEFAULT_VOICE_CHAT_SETTINGS,
    maxVoiceDistance: 64,
    enableGroups: false,
    forceVoiceChat: true,
    loginTimeoutMs: 15_000,
  };
  const modConfig = upsertVoiceChatSettingsModConfig(
    [
      {
        slug: "worldedit",
        path: "worldedit/config.properties",
        format: "properties",
        values: { "max-blocks-changed": "100000" },
      },
    ],
    settings,
  );
  assert.equal(modConfig.length, 2);
  assert.deepEqual(modConfig[1], {
    slug: "simple-voice-chat",
    path: VOICE_CHAT_CONFIG_PATH,
    format: "properties",
    values: voiceChatSettingsToProperties(settings),
  });
  assert.deepEqual(readVoiceChatSettings(modConfig), {
    configured: true,
    settings,
  });
});

test("readVoiceChatSettings normalizes malformed stored values", () => {
  const out = readVoiceChatSettings([
    {
      slug: "simple-voice-chat",
      path: VOICE_CHAT_CONFIG_PATH,
      format: "properties",
      values: {
        max_voice_distance: "999",
        whisper_distance: "-10",
        broadcast_range: "bad",
        enable_groups: "false",
        allow_recording: "nope",
        login_timeout: "500",
      },
    },
  ]);
  assert.equal(out.settings.maxVoiceDistance, 256);
  assert.equal(out.settings.whisperDistance, 0);
  assert.equal(out.settings.broadcastRange, -1);
  assert.equal(out.settings.enableGroups, false);
  assert.equal(out.settings.allowRecording, true);
  assert.equal(out.settings.loginTimeoutMs, 1000);
});

test("voiceChatSettingsEqual compares normalized settings", () => {
  assert.equal(
    voiceChatSettingsEqual(DEFAULT_VOICE_CHAT_SETTINGS, {
      ...DEFAULT_VOICE_CHAT_SETTINGS,
      maxVoiceDistance: 999,
    }),
    false,
  );
  assert.equal(
    voiceChatSettingsEqual(DEFAULT_VOICE_CHAT_SETTINGS, {
      ...DEFAULT_VOICE_CHAT_SETTINGS,
    }),
    true,
  );
});
