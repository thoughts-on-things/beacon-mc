// Pure assembly for `voice.diagnose`. The verb does the IO (docker inspect +
// log tail, reading the on-disk config) and hands the raw facts here; this file
// turns them into an ordered list of operator-facing checks. Kept pure so it's
// unit-testable without a Docker socket or filesystem.
//
// The split mirrors the real failure modes Beacon CAN prove from inside the
// host — plugin present, UDP port published, config written, voice socket bound
// — versus the one it cannot (the external firewall / cloud SG / home router),
// which is surfaced honestly as a manual step rather than a fake green check.

import type { LoaderKind } from "@beacon/shared/server-loader";

export type VoiceCheckStatus = "pass" | "warn" | "fail" | "unknown";

export type VoiceCheck = {
  id: string;
  label: string;
  status: VoiceCheckStatus;
  detail: string;
  hint: string | null;
};

export type VoiceConfigSnapshot = {
  found: boolean;
  path: string | null;
  port: string | null;
  bindAddress: string | null;
  voiceHost: string | null;
};

export type VoiceDiagnostics = {
  // No check came back `fail`. Warnings/unknowns don't flip this — they're
  // things to look at, not proven breakage.
  ok: boolean;
  // Voice is meant to be running (in the applied or desired mod set). When
  // false the report is a single "voice is off" line.
  expected: boolean;
  dockerAvailable: boolean;
  containerRunning: boolean;
  checks: VoiceCheck[];
  // Plain-words summary of what a client actually dials.
  effectiveVoiceHost: string;
  config: VoiceConfigSnapshot;
  // Verbatim Simple Voice Chat log lines, oldest → newest.
  logLines: string[];
};

export type VoiceDiagnosticsInput = {
  expected: boolean;
  dockerAvailable: boolean;
  containerRunning: boolean;
  // Simple Voice Chat present in the running server's mod set vs. the active
  // loadout's desired set (the two diverge while an apply is staged).
  pluginApplied: boolean;
  pluginDesired: boolean;
  loaderKind: LoaderKind;
  // The port SVC binds inside the container (always SIMPLE_VOICE_CHAT_PORT).
  internalPort: number;
  // The host-side port from the container's `<n>/udp` binding, or null when the
  // container doesn't publish the voice port at all.
  publishedPort: number | null;
  // MC_VOICE_HOST_PORT — the port the operator means to expose.
  envVoiceHostPort: number;
  publicHost: string | null;
  configPath: string | null;
  // Raw `voicechat-server.properties` contents, or null when the file is absent.
  configText: string | null;
  // Raw recent container log tail (unfiltered).
  logText: string;
};

const SVC_LINE = /voicechat|voice chat|VoiceChatServerThread/i;
const SVC_STARTED = /voice chat server started/i;
const SVC_BIND_FAIL = /failed to bind|address already in use|bindexception/i;

const FIREWALL_HINT = "beacon firewall --apply --yes";

function parseProperties(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

// SVC voice_host is a hostname, a host:port, or a bare port. A value that's all
// digits is the port-only form (auto host, explicit port).
function isPortOnly(voiceHost: string): boolean {
  return /^\d+$/.test(voiceHost.trim());
}

// The UDP port a client actually dials, read from voice_host when it carries one
// (a bare port, or the `:port` suffix of host:port). Returns null when voice_host
// is empty/host-only, so callers fall back to the published host port.
function voiceHostPort(voiceHost: string | null): number | null {
  const value = voiceHost?.trim() ?? "";
  if (!value) return null;
  if (isPortOnly(value)) return Number(value);
  const match = value.match(/:(\d{1,5})$/);
  if (!match) return null;
  const port = Number(match[1]);
  return port >= 1 && port <= 65535 ? port : null;
}

function describeVoiceHost(
  voiceHost: string | null,
  fallbackPort: number,
): string {
  const value = voiceHost?.trim() ?? "";
  if (!value) return `auto-detected host · UDP ${fallbackPort}`;
  if (isPortOnly(value)) return `auto-detected host · UDP ${value}`;
  return value;
}

export function buildVoiceDiagnostics(
  input: VoiceDiagnosticsInput,
): VoiceDiagnostics {
  const props = input.configText ? parseProperties(input.configText) : null;
  const config: VoiceConfigSnapshot = {
    found: props !== null,
    path: input.configPath,
    port: props?.port ?? null,
    bindAddress: props?.bind_address ?? null,
    // An empty value in the file still means "present, auto-detect"; null means
    // the key was never written.
    voiceHost: props ? (props.voice_host ?? "") : null,
  };

  const logLines = input.logText
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l && SVC_LINE.test(l))
    .slice(-20);

  // The host port Docker publishes (best guess: the live binding, else the
  // operator's configured MC_VOICE_HOST_PORT).
  const externalPort = input.publishedPort ?? input.envVoiceHostPort;
  // The port a client is actually told to dial: a pinned voice_host wins (a
  // preserved manual tunnel/forward can point at a different port than Docker's
  // binding), otherwise the published host port.
  const dialPort = voiceHostPort(config.voiceHost) ?? externalPort;
  const effectiveVoiceHost = describeVoiceHost(config.voiceHost, externalPort);

  // Voice off: one line, nothing else to check.
  if (!input.expected) {
    return {
      ok: true,
      expected: false,
      dockerAvailable: input.dockerAvailable,
      containerRunning: input.containerRunning,
      checks: [
        {
          id: "off",
          label: "Voice chat is off",
          status: "unknown",
          detail:
            "Proximity voice isn't enabled on this server. Turn it on, then run the check again.",
          hint: null,
        },
      ],
      effectiveVoiceHost,
      config,
      logLines,
    };
  }

  const checks: VoiceCheck[] = [];

  // 1. Plugin/mod present in the running server.
  if (input.pluginApplied) {
    checks.push({
      id: "plugin",
      label: "Server plugin installed",
      status: "pass",
      detail: `Simple Voice Chat is in the running server's ${
        input.loaderKind === "mod" ? "mods" : "plugins"
      }.`,
      hint: null,
    });
  } else if (input.pluginDesired) {
    checks.push({
      id: "plugin",
      label: "Server plugin installed",
      status: "warn",
      detail:
        "Voice is enabled in the active loadout but the running server hasn't loaded it yet.",
      hint: "Apply the loadout (recreate) so the server picks up the voice plugin.",
    });
  } else {
    checks.push({
      id: "plugin",
      label: "Server plugin installed",
      status: "fail",
      detail: "Simple Voice Chat isn't in the running server's mod set.",
      hint: "Re-enable voice so Beacon re-adds the plugin and recreates the server.",
    });
  }

  // 2. Container is up.
  if (!input.dockerAvailable) {
    checks.push({
      id: "container",
      label: "Server running",
      status: "unknown",
      detail: "Beacon can't reach the container runtime to check live state.",
      hint: null,
    });
  } else if (input.containerRunning) {
    checks.push({
      id: "container",
      label: "Server running",
      status: "pass",
      detail: "The Minecraft container is up.",
      hint: null,
    });
  } else {
    checks.push({
      id: "container",
      label: "Server running",
      status: "fail",
      detail: "The Minecraft container isn't running, so voice can't be up.",
      hint: "Start the server, then re-run the check.",
    });
  }

  // 3. UDP voice port published by the container.
  if (!input.dockerAvailable) {
    checks.push({
      id: "udp-port",
      label: "UDP voice port published",
      status: "unknown",
      detail: "Can't inspect the container's port bindings.",
      hint: null,
    });
  } else if (input.publishedPort !== null) {
    checks.push({
      id: "udp-port",
      label: "UDP voice port published",
      status: "pass",
      detail: `Host ${input.publishedPort}/udp → container ${input.internalPort}/udp.`,
      hint: null,
    });
  } else {
    checks.push({
      id: "udp-port",
      label: "UDP voice port published",
      status: "fail",
      detail: `The container isn't publishing ${input.internalPort}/udp, so no voice traffic can reach the plugin.`,
      hint: "Recreate the server — Beacon re-adds the UDP port binding on recreate.",
    });
  }

  // 4. Managed config written.
  if (config.found) {
    checks.push({
      id: "config",
      label: "Voice config written",
      status: "pass",
      detail: `port=${config.port ?? "?"}, bind_address=${
        config.bindAddress ?? "?"
      }, voice_host=${config.voiceHost === "" ? "(auto)" : config.voiceHost}.`,
      hint: null,
    });
  } else {
    checks.push({
      id: "config",
      label: "Voice config written",
      status: input.containerRunning ? "fail" : "unknown",
      detail:
        "Beacon hasn't written voicechat-server.properties for the running loader.",
      hint: "Re-apply voice — the recreate writes the config while the server is stopped.",
    });
  }

  // 5. Voice socket bound (from the server log).
  const bindFail = logLines.find((l) => SVC_BIND_FAIL.test(l));
  const started = logLines.find((l) => SVC_STARTED.test(l));
  if (bindFail) {
    checks.push({
      id: "socket",
      label: "Voice server started",
      status: "fail",
      detail: `The voice server failed to bind its UDP socket: ${bindFail}`,
      hint: "Usually a stale process on the port or a bad bind_address — recreate the server.",
    });
  } else if (started) {
    checks.push({
      id: "socket",
      label: "Voice server started",
      status: "pass",
      detail: started,
      hint: null,
    });
  } else {
    checks.push({
      id: "socket",
      label: "Voice server started",
      status: "unknown",
      detail:
        "No voice startup line in the recent logs — the server may have started before the log window.",
      hint: "Restart the server and run the check again right after it boots.",
    });
  }

  // 6. What clients dial — the voice_host strategy + proxy/port caveats.
  // Both null (key/file absent) and "" (present but blank) mean SVC auto-detects
  // host AND port from the Minecraft connection.
  const voiceHost = config.voiceHost;
  const autoDetect = voiceHost === null || voiceHost === "";
  if (voiceHost && !isPortOnly(voiceHost)) {
    const host = voiceHost.split(":")[0] ?? voiceHost;
    if (host.endsWith(".ts.net")) {
      checks.push({
        id: "voice-host",
        label: "Clients dial",
        status: "warn",
        detail: `voice_host is a Tailscale name (${voiceHost}).`,
        hint: "Tailscale Serve/Funnel only proxy TCP, so UDP voice won't traverse it. Players must reach voice over the host's direct public address, or be on your tailnet.",
      });
    } else {
      checks.push({
        id: "voice-host",
        label: "Clients dial",
        status: "warn",
        detail: `voice_host is pinned to ${voiceHost}.`,
        hint: `Make sure ${host} forwards UDP ${dialPort} straight to this server — a TCP-only proxy (Cloudflare-proxied DNS, Caddy, Tailscale Serve) passes the game but drops voice.`,
      });
    }
  } else if (autoDetect && externalPort !== input.internalPort) {
    // Auto-detect with a mismatched external port = the pre-fix bug: SVC will
    // announce the bound port, not the published one.
    checks.push({
      id: "voice-host",
      label: "Clients dial",
      status: "fail",
      detail: `Auto-detect announces ${input.internalPort}, but the host publishes ${externalPort} — clients dial the wrong port.`,
      hint: "Re-apply voice so Beacon writes a port-only voice_host that corrects the announced port.",
    });
  } else {
    checks.push({
      id: "voice-host",
      label: "Clients dial",
      status: "pass",
      detail: `${effectiveVoiceHost} (same address players use for the game).`,
      hint: null,
    });
  }

  // 7. External UDP path — the one thing Beacon can't verify from in here.
  checks.push({
    id: "external",
    label: "Open UDP port (verify in-game)",
    status: "unknown",
    detail: `Beacon can't test the host firewall, cloud security group, or home router from inside the server. Open ${dialPort}/udp — the port clients dial — on every layer.`,
    hint: `Run \`${FIREWALL_HINT}\` for the host, mirror the rule in any cloud console, then confirm in-game: the Simple Voice Chat mic icon turns green when a player's client reaches the voice server (red/crossed = the UDP path is still blocked).`,
  });

  return {
    ok: !checks.some((c) => c.status === "fail"),
    expected: true,
    dockerAvailable: input.dockerAvailable,
    containerRunning: input.containerRunning,
    checks,
    effectiveVoiceHost,
    config,
    logLines,
  };
}
