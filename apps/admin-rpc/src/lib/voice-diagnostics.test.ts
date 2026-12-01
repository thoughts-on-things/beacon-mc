import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildVoiceDiagnostics,
  type VoiceDiagnosticsInput,
} from "./voice-diagnostics.js";

const STARTED_LOG =
  "[12:00:00] [VoiceChatServerThread/INFO]: Voice chat server started at port 24454";
const BIND_FAIL_LOG =
  "[12:00:00] [VoiceChatServerThread/ERROR]: Failed to bind to address '0.0.0.0', make sure no other application is running at UDP port 24454";

function base(over: Partial<VoiceDiagnosticsInput> = {}): VoiceDiagnosticsInput {
  return {
    expected: true,
    dockerAvailable: true,
    containerRunning: true,
    pluginApplied: true,
    pluginDesired: true,
    loaderKind: "plugin",
    internalPort: 24454,
    publishedPort: 24454,
    envVoiceHostPort: 24454,
    publicHost: null,
    configPath: "/mc-data/plugins/voicechat/voicechat-server.properties",
    configText: "port=24454\nbind_address=*\nvoice_host=\n",
    logText: STARTED_LOG,
    ...over,
  };
}

function check(report: ReturnType<typeof buildVoiceDiagnostics>, id: string) {
  const found = report.checks.find((c) => c.id === id);
  assert.ok(found, `expected a "${id}" check`);
  return found;
}

test("a healthy server passes every verifiable check", () => {
  const report = buildVoiceDiagnostics(base());
  assert.equal(report.ok, true);
  assert.equal(report.expected, true);
  assert.equal(check(report, "plugin").status, "pass");
  assert.equal(check(report, "container").status, "pass");
  assert.equal(check(report, "udp-port").status, "pass");
  assert.equal(check(report, "config").status, "pass");
  assert.equal(check(report, "socket").status, "pass");
  assert.equal(check(report, "voice-host").status, "pass");
  // The external path is never asserted green — it can't be probed from here.
  assert.equal(check(report, "external").status, "unknown");
});

test("voice off returns a single explanatory check", () => {
  const report = buildVoiceDiagnostics(
    base({ expected: false, pluginApplied: false, pluginDesired: false }),
  );
  assert.equal(report.ok, true);
  assert.equal(report.expected, false);
  assert.equal(report.checks.length, 1);
  assert.equal(report.checks[0]!.id, "off");
});

test("a bind failure in the log fails the socket check", () => {
  const report = buildVoiceDiagnostics(base({ logText: BIND_FAIL_LOG }));
  const socket = check(report, "socket");
  assert.equal(socket.status, "fail");
  assert.match(socket.detail, /Failed to bind/);
  assert.equal(report.ok, false);
});

test("an unpublished UDP port fails the port check", () => {
  const report = buildVoiceDiagnostics(base({ publishedPort: null }));
  assert.equal(check(report, "udp-port").status, "fail");
  assert.equal(report.ok, false);
});

test("a missing config file fails while the server is running", () => {
  const report = buildVoiceDiagnostics(base({ configText: null }));
  const cfg = check(report, "config");
  assert.equal(cfg.status, "fail");
  assert.equal(report.config.found, false);
});

test("desired-but-not-applied plugin warns instead of failing", () => {
  const report = buildVoiceDiagnostics(
    base({ pluginApplied: false, pluginDesired: true }),
  );
  assert.equal(check(report, "plugin").status, "warn");
});

test("a Tailscale voice_host warns about UDP not traversing Serve", () => {
  const report = buildVoiceDiagnostics(
    base({
      publicHost: "my-box.tail1234.ts.net",
      configText:
        "port=24454\nbind_address=*\nvoice_host=my-box.tail1234.ts.net:24454\n",
    }),
  );
  const vh = check(report, "voice-host");
  assert.equal(vh.status, "warn");
  assert.match(vh.hint ?? "", /Tailscale/);
});

test("auto-detect with a mismatched published port is flagged as broken", () => {
  // Pre-fix shape: empty voice_host while the host publishes a different port.
  const report = buildVoiceDiagnostics(
    base({
      publishedPort: 24460,
      envVoiceHostPort: 24460,
      configText: "port=24454\nbind_address=*\nvoice_host=\n",
    }),
  );
  const vh = check(report, "voice-host");
  assert.equal(vh.status, "fail");
  assert.match(vh.detail, /wrong port/);
  assert.equal(report.ok, false);
});

test("a port-only voice_host is accepted (the hardened shape)", () => {
  const report = buildVoiceDiagnostics(
    base({
      publishedPort: 24460,
      envVoiceHostPort: 24460,
      configText: "port=24454\nbind_address=*\nvoice_host=24460\n",
    }),
  );
  assert.equal(check(report, "voice-host").status, "pass");
  assert.match(report.effectiveVoiceHost, /UDP 24460/);
});

test("an absent voice_host (no key/file) with a mismatched port is flagged too", () => {
  // configText null => config.voiceHost is null, which is still auto-detect.
  const report = buildVoiceDiagnostics(
    base({ configText: null, publishedPort: 24460, envVoiceHostPort: 24460 }),
  );
  assert.equal(check(report, "voice-host").status, "fail");
  assert.match(check(report, "voice-host").detail, /wrong port/);
});

test("firewall guidance uses the pinned voice_host port, not the Docker binding", () => {
  // Docker publishes 24454, but voice_host pins a different port (e.g. a
  // preserved manual tunnel) — clients dial 30000, so that's what to open.
  const report = buildVoiceDiagnostics(
    base({
      publishedPort: 24454,
      configText: "port=24454\nbind_address=*\nvoice_host=play.example.com:30000\n",
    }),
  );
  assert.match(check(report, "external").detail, /30000\/udp/);
  assert.match(check(report, "voice-host").hint ?? "", /UDP 30000/);
});

test("docker being unreachable degrades to unknowns, not failures", () => {
  const report = buildVoiceDiagnostics(
    base({
      dockerAvailable: false,
      containerRunning: false,
      publishedPort: null,
      logText: "",
    }),
  );
  assert.equal(check(report, "container").status, "unknown");
  assert.equal(check(report, "udp-port").status, "unknown");
  // No hard failures purely from Docker being out of reach in dev.
  assert.equal(report.ok, true);
});

test("only Simple Voice Chat log lines are surfaced, newest last", () => {
  const report = buildVoiceDiagnostics(
    base({
      logText: [
        "[INFO]: Starting minecraft server",
        "[INFO]: some unrelated plugin loaded",
        STARTED_LOG,
        "[INFO]: Done (12.3s)!",
      ].join("\n"),
    }),
  );
  assert.equal(report.logLines.length, 1);
  assert.match(report.logLines[0]!, /Voice chat server started/);
});
