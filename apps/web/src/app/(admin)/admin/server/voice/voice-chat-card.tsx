"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Loader2,
  Mic,
  Network,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  XCircle,
} from "lucide-react";

import { SettingsSummary } from "@/components/settings-summary";
import type { VerbOutput } from "@beacon/shared/rpc";
import { clientPackLoaderLabel } from "@beacon/shared/client-pack";
import {
  VOICE_CHAT_PERMISSION_NODES,
  voiceChatSettingsEqual,
} from "@beacon/shared/voice-chat";
import {
  Badge,
  Button,
  CopyButton,
  Field,
  Input,
  NativeSelect,
  StatusDot,
  Switch,
  cn,
} from "@thoughts-on-things/beacon-ui";

import {
  DELAY_OPTIONS,
  Fact,
  FeatureApplyDialog,
} from "@/components/server-feature-toggle";
import {
  applyVoiceChat,
  configureVoiceChat,
  runVoiceDiagnostics,
  type VoiceApplyActionResult,
  type VoiceConfigureActionResult,
  type VoiceDiagnoseActionResult,
} from "@/lib/actions/voice";

type VoiceState = VerbOutput<"voice.get">;
type VoiceReport = VerbOutput<"voice.diagnose">;
type VoiceCheck = VoiceReport["checks"][number];

export function VoiceChatPanel({
  voice,
  readOnly,
  operationInFlight,
}: {
  voice: VoiceState;
  readOnly: boolean;
  operationInFlight: boolean;
}) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  // The state the operator is toggling toward (defaults to current desired).
  const [target, setTarget] = React.useState(voice.enabled);
  const [delaySeconds, setDelaySeconds] = React.useState("30");
  const [warningMessage, setWarningMessage] = React.useState("");
  const [result, setResult] = React.useState<VoiceApplyActionResult | null>(
    null,
  );
  const [pending, startTransition] = React.useTransition();

  // Desired (active loadout) differs from running (applied snapshot): an apply
  // is staged or in flight.
  const pendingApply = voice.enabled !== voice.applied;

  const status: { label: string; tone: React.ComponentProps<typeof StatusDot>["tone"] } =
    !readOnly && (operationInFlight || pendingApply)
      ? { label: "Applying", tone: "warning" }
      : voice.enabled
        ? { label: "Enabled", tone: "online" }
        : { label: "Off", tone: "neutral" };

  function requestToggle(next: boolean) {
    setTarget(next);
    setResult(null);
    setWarningMessage("");
    setDelaySeconds("30");
    setConfirmOpen(true);
  }

  function submit() {
    const fd = new FormData();
    fd.set("enabled", String(target));
    fd.set("delaySeconds", delaySeconds);
    if (target && warningMessage.trim()) {
      fd.set("warningMessage", warningMessage.trim());
    }
    startTransition(async () => {
      const res = await applyVoiceChat(null, fd);
      // On a real apply the action redirects to the activity view, so we only
      // land here on a no-op or an error.
      setResult(res);
      if (res.ok) setConfirmOpen(false);
    });
  }

  const toggleDisabled = !voice.compatible || operationInFlight || pending;
  const portSpec = `${voice.voicePort}/udp`;
  const voiceTarget = voice.publicHost
    ? `${voice.publicHost}:${voice.voicePort}`
    : `${voice.voicePort}/udp`;

  return (
    <div className="space-y-5">
      {/* Toggle + status */}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <StatusDot tone={status.tone} />
            <span className="font-pixel text-sm uppercase tracking-[0.14em] text-foreground">
              Proximity voice
            </span>
            <Badge tone={voice.enabled ? "success" : "muted"} size="sm">
              {status.label}
            </Badge>
          </div>
          <p className="mt-1.5 text-sm text-text-secondary">
            Simple Voice Chat adds positional, in-world voice. Beacon installs
            the server mod and folds the matching client mod into your players&apos;
            install — the launcher adds it automatically.
          </p>
        </div>
        {!readOnly ? (
          <Switch
            checked={voice.enabled}
            onCheckedChange={requestToggle}
            disabled={toggleDisabled}
            aria-label={voice.enabled ? "Disable voice chat" : "Enable voice chat"}
          />
        ) : null}
      </div>

      {readOnly && (pendingApply || (voice.enabled && !voice.settingsApplied)) ? (
        <p className="text-sm text-warning">
          The running server differs from the saved loadout.
        </p>
      ) : null}

      {/* Incompatible loader */}
      {!voice.compatible ? (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-block border border-warning/55 bg-warning/12 px-3 py-2 text-sm text-warning"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>{voice.reason}</span>
        </p>
      ) : (
        <>
          {/* Spec facts */}
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Fact label="Server mod" value="simple-voice-chat" mono />
            <Fact
              label="Players install"
              value={`${clientPackLoaderLabel(voice.clientLoader)} mod`}
            />
            <Fact label="Voice target" value={voiceTarget} mono />
          </dl>

          {/* Network step — the one manual bit */}
          <section className="rounded-block border border-border-strong bg-muted/15 p-3">
            <div className="flex items-center gap-2">
              <Network className="size-4 text-text-faint" aria-hidden />
              <h4 className="font-pixel text-xs uppercase tracking-[0.16em] text-foreground">
                Open the voice port
              </h4>
            </div>
            <p className="mt-1.5 text-sm text-text-secondary">
              Voice runs over <span className="font-mono">{portSpec}</span> — a
              separate UDP port from the game. A player who can join but
              can&apos;t hear anyone almost always has a closed UDP port. Open it
              on the host firewall <em>and</em> any cloud security group / home
              router.
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <code className="rounded-block border border-border-strong bg-background/60 px-2 py-1 font-mono text-xs text-foreground">
                beacon firewall --apply --yes
              </code>
              <CopyButton
                value="beacon firewall --apply --yes"
                aria-label="Copy firewall command"
              />
              <span className="text-xs text-text-faint">
                opens game + voice ports via ufw
              </span>
            </div>
          </section>

          {/* Players step */}
          <section className="rounded-block border border-border-strong bg-muted/15 p-3">
            <div className="flex items-center gap-2">
              <Users className="size-4 text-text-faint" aria-hidden />
              <h4 className="font-pixel text-xs uppercase tracking-[0.16em] text-foreground">
                Players
              </h4>
            </div>
            <p className="mt-1.5 text-sm text-text-secondary">
              One-click Play in the Beacon launcher and the{" "}
              <span className="font-mono">.mrpack</span> download both install
              the voice mod. For other launchers, the install guide lists it
              with a download.
            </p>
            <div className="mt-2.5 flex items-start gap-2 rounded-block border border-border-strong bg-background/40 px-2.5 py-2">
              <Mic className="mt-0.5 size-4 shrink-0 text-text-faint" aria-hidden />
              <p className="text-xs text-text-secondary">
                <span className="font-medium text-foreground">
                  First time in voice:
                </span>{" "}
                each player presses <kbd className="font-mono">V</kbd> to open
                the voice menu, picks a microphone and speaker, then chooses{" "}
                <span className="text-foreground">Push-to-talk</span> or{" "}
                <span className="text-foreground">Voice activation</span>. If the
                mod loads but nobody hears anyone, a player usually skipped this
                first-run setup — it&apos;s per-player and not something the
                server can set.
              </p>
            </div>
            <Button asChild variant="ghost" size="sm" className="mt-2">
              <a href="/install-guide">
                <ShieldCheck className="size-4" aria-hidden />
                Open the install guide
              </a>
            </Button>
          </section>

          {readOnly ? (
            <SettingsSummary values={{
              "Max distance": `${voice.settings.maxVoiceDistance} blocks`,
              "Whisper distance": `${voice.settings.whisperDistance} blocks`,
              "Broadcast range": voice.settings.broadcastRange === -1
                ? "Same as max distance"
                : `${voice.settings.broadcastRange} blocks`,
              "Groups": voice.settings.enableGroups,
              "Recording": voice.settings.allowRecording,
              "Spectators can talk": voice.settings.spectatorInteraction,
              "Talk to spectated players": voice.settings.spectatorPlayerPossession,
              "Require the mod": voice.settings.forceVoiceChat,
              "Login timeout": `${voice.settings.loginTimeoutMs} ms`,
              "Ping replies": voice.settings.allowPings,
            }} />
          ) : (
            <VoiceSettings voice={voice} operationInFlight={operationInFlight} />
          )}

          {/* Test / diagnostics step */}
          <VoiceDiagnostics />
        </>
      )}

      {result && !result.ok ? (
        <p
          role="alert"
          className="rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
        >
          {result.error}
        </p>
      ) : null}
      {result && result.ok && !result.changed ? (
        <p className="rounded-block border border-border-strong bg-muted/20 px-3 py-2 text-sm text-text-secondary">
          Voice chat is already {voice.enabled ? "enabled" : "off"}.
        </p>
      ) : null}

      <FeatureApplyDialog
        open={!readOnly && confirmOpen}
        onOpenChange={(next) => {
          setConfirmOpen(next);
          if (!next) setTarget(voice.enabled);
        }}
        enabling={target}
        title={target ? "Enable voice chat" : "Disable voice chat"}
        description={
          target
            ? "Beacon adds Simple Voice Chat to the server, backs up the world, and recreates the container so the mod loads. Players online will be disconnected."
            : "Beacon removes Simple Voice Chat, backs up the world, and recreates the container. Players online will be disconnected."
        }
        notice={
          target && !voice.hasActiveLoadout
            ? "This captures your current server as its first loadout, then adds voice to it."
            : undefined
        }
        delaySeconds={delaySeconds}
        onDelayChange={setDelaySeconds}
        warningMessage={warningMessage}
        onWarningChange={setWarningMessage}
        warningPlaceholder="Restarting to enable voice chat — back in a minute."
        submitLabel={target ? "Enable voice" : "Disable voice"}
        onSubmit={submit}
        pending={pending}
        error={result && !result.ok ? result.error : null}
      />
    </div>
  );
}

type VoiceSettingsState = VoiceState["settings"];

function VoiceSettings({
  voice,
  operationInFlight,
}: {
  voice: VoiceState;
  operationInFlight: boolean;
}) {
  const router = useRouter();
  const [settings, setSettings] = React.useState<VoiceSettingsState>(
    voice.settings,
  );
  const [delaySeconds, setDelaySeconds] = React.useState("30");
  const [warningMessage, setWarningMessage] = React.useState("");
  const [result, setResult] =
    React.useState<VoiceConfigureActionResult | null>(null);
  const [pending, startTransition] = React.useTransition();

  const dirty = !voiceChatSettingsEqual(settings, voice.settings);
  const pendingApply = voice.enabled && !voice.settingsApplied;
  const disabled = operationInFlight || pending || !voice.compatible;

  function update(patch: Partial<VoiceSettingsState>) {
    setSettings((current) => ({ ...current, ...patch }));
    setResult(null);
  }

  function updateNumber(
    key: keyof Pick<
      VoiceSettingsState,
      | "maxVoiceDistance"
      | "whisperDistance"
      | "broadcastRange"
      | "loginTimeoutMs"
    >,
    value: number,
  ) {
    if (Number.isFinite(value)) update({ [key]: value });
  }

  function submit() {
    const fd = new FormData();
    fd.set("maxVoiceDistance", String(settings.maxVoiceDistance));
    fd.set("whisperDistance", String(settings.whisperDistance));
    fd.set("broadcastRange", String(settings.broadcastRange));
    fd.set("enableGroups", String(settings.enableGroups));
    fd.set("allowRecording", String(settings.allowRecording));
    fd.set("spectatorInteraction", String(settings.spectatorInteraction));
    fd.set(
      "spectatorPlayerPossession",
      String(settings.spectatorPlayerPossession),
    );
    fd.set("forceVoiceChat", String(settings.forceVoiceChat));
    fd.set("loginTimeoutMs", String(settings.loginTimeoutMs));
    fd.set("allowPings", String(settings.allowPings));
    if (voice.enabled) {
      fd.set("delaySeconds", delaySeconds);
      if (warningMessage.trim()) {
        fd.set("warningMessage", warningMessage.trim());
      }
    }

    startTransition(async () => {
      const res = await configureVoiceChat(null, fd);
      setResult(res);
      if (res.ok) router.refresh();
    });
  }

  return (
    <section className="rounded-block border border-border-strong bg-muted/15 p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <SlidersHorizontal className="size-4 text-text-faint" aria-hidden />
            <h4 className="font-pixel text-xs uppercase tracking-[0.16em] text-foreground">
              Voice settings
            </h4>
            <Badge
              tone={dirty ? "warning" : pendingApply ? "warning" : "muted"}
              size="sm"
            >
              {dirty
                ? "Unsaved"
                : pendingApply
                  ? "Restart pending"
                  : voice.settingsConfigured
                    ? "Custom"
                    : "Defaults"}
            </Badge>
          </div>
          <p className="mt-1.5 text-sm text-text-secondary">
            Tune the Simple Voice Chat server config Beacon writes on recreate.
            Networking stays managed separately so the voice port cannot drift.
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={submit}
          disabled={disabled || !dirty}
        >
          {pending ? (
            <Loader2 className="animate-(--animate-block-spin)" />
          ) : (
            <Save className="size-4" aria-hidden />
          )}
          {pending ? "Saving..." : voice.enabled ? "Save + restart" : "Save"}
        </Button>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <Field label="Max distance" hint="Normal voice range in blocks.">
          <Input
            type="number"
            min={1}
            max={256}
            value={settings.maxVoiceDistance}
            disabled={disabled}
            onChange={(e) =>
              updateNumber("maxVoiceDistance", e.currentTarget.valueAsNumber)
            }
          />
        </Field>
        <Field label="Whisper distance" hint="Whisper range in blocks.">
          <Input
            type="number"
            min={0}
            max={256}
            value={settings.whisperDistance}
            disabled={disabled}
            onChange={(e) =>
              updateNumber("whisperDistance", e.currentTarget.valueAsNumber)
            }
          />
        </Field>
        <Field label="Broadcast range" hint="-1 follows max distance.">
          <Input
            type="number"
            min={-1}
            max={512}
            value={settings.broadcastRange}
            disabled={disabled}
            onChange={(e) =>
              updateNumber("broadcastRange", e.currentTarget.valueAsNumber)
            }
          />
        </Field>
      </div>

      <div className="mt-3 grid gap-2 md:grid-cols-2">
        <VoiceToggle
          label="Groups"
          description="Allow group voice chats."
          checked={settings.enableGroups}
          disabled={disabled}
          onCheckedChange={(enableGroups) => update({ enableGroups })}
        />
        <VoiceToggle
          label="Recording"
          description="Allow clients to record voice chat audio."
          checked={settings.allowRecording}
          disabled={disabled}
          onCheckedChange={(allowRecording) => update({ allowRecording })}
        />
        <VoiceToggle
          label="Spectators can talk"
          description="Allow spectators to talk to other players."
          checked={settings.spectatorInteraction}
          disabled={disabled}
          onCheckedChange={(spectatorInteraction) =>
            update({ spectatorInteraction })
          }
        />
        <VoiceToggle
          label="Spectated players"
          description="Allow spectators to talk to the player they watch."
          checked={settings.spectatorPlayerPossession}
          disabled={disabled}
          onCheckedChange={(spectatorPlayerPossession) =>
            update({ spectatorPlayerPossession })
          }
        />
        <VoiceToggle
          label="Require the mod"
          description="Kick players who connect without Simple Voice Chat."
          checked={settings.forceVoiceChat}
          disabled={disabled}
          onCheckedChange={(forceVoiceChat) => update({ forceVoiceChat })}
        />
        <VoiceToggle
          label="Ping replies"
          description="Let external SVC checks ping the voice socket."
          checked={settings.allowPings}
          disabled={disabled}
          onCheckedChange={(allowPings) => update({ allowPings })}
        />
      </div>

      {settings.forceVoiceChat ? (
        <Field
          className="mt-3 max-w-xs"
          label="Login timeout"
          hint="Milliseconds to wait for the client mod handshake."
        >
          <Input
            type="number"
            min={1000}
            max={60000}
            step={500}
            value={settings.loginTimeoutMs}
            disabled={disabled}
            onChange={(e) =>
              updateNumber("loginTimeoutMs", e.currentTarget.valueAsNumber)
            }
          />
        </Field>
      ) : null}

      <div className="mt-3 rounded-block border border-border-strong bg-background/40 px-2.5 py-2">
        <p className="text-xs text-text-secondary">
          Simple Voice Chat grants{" "}
          <code className="font-mono text-foreground">
            {VOICE_CHAT_PERMISSION_NODES.groups}
          </code>{" "}
          to everyone by default. If LuckPerms or another permission manager
          blocks non-op players from joining open groups, grant that node to the
          default group.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <code className="rounded-block border border-border-strong bg-background/60 px-2 py-1 font-mono text-xs text-foreground">
            lp group default permission set voicechat.groups true
          </code>
          <CopyButton
            value="lp group default permission set voicechat.groups true"
            aria-label="Copy LuckPerms voice groups command"
          />
        </div>
      </div>

      {voice.enabled ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,14rem)_1fr]">
          <Field label="Restart timing">
            <NativeSelect
              value={delaySeconds}
              onChange={(e) => setDelaySeconds(e.target.value)}
              disabled={disabled}
            >
              {DELAY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
          {delaySeconds !== "0" ? (
            <Field
              label="In-game warning"
              hint="Shown to online players during the countdown. Optional."
            >
              <Input
                value={warningMessage}
                onChange={(e) => setWarningMessage(e.currentTarget.value)}
                maxLength={200}
                disabled={disabled}
                placeholder="Restarting to update voice chat settings."
              />
            </Field>
          ) : null}
        </div>
      ) : (
        <p className="mt-3 text-xs text-text-faint">
          Voice is off. Saved settings will be written the next time voice is
          enabled.
        </p>
      )}

      {result && !result.ok ? (
        <p
          role="alert"
          className="mt-3 rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
        >
          {result.error}
        </p>
      ) : null}
      {result && result.ok && result.alreadyRunning ? (
        <p
          role="alert"
          className="mt-3 rounded-block border border-warning/55 bg-warning/12 px-3 py-2 text-sm text-warning"
        >
          Another server operation is running. Wait for it to finish, then save
          again to apply these settings.
        </p>
      ) : null}
      {result && result.ok && !result.changed && !result.alreadyRunning ? (
        <p className="mt-3 rounded-block border border-border-strong bg-muted/20 px-3 py-2 text-sm text-text-secondary">
          Voice settings are already current.
        </p>
      ) : null}
      {result && result.ok && result.changed && !result.operationId ? (
        <p className="mt-3 rounded-block border border-success/45 bg-success/12 px-3 py-2 text-sm text-success">
          Voice settings saved.
        </p>
      ) : null}
    </section>
  );
}

function VoiceToggle({
  label,
  description,
  checked,
  disabled,
  onCheckedChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-block border border-border-strong bg-background/40 px-2.5 py-2">
      <div className="min-w-0">
        <p className="font-pixel text-xs uppercase tracking-[0.14em] text-foreground">
          {label}
        </p>
        <p className="mt-0.5 text-xs text-text-faint">{description}</p>
      </div>
      <Switch
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        aria-label={label}
      />
    </div>
  );
}

const CHECK_TONE: Record<
  VoiceCheck["status"],
  { Icon: typeof CheckCircle2; className: string }
> = {
  pass: { Icon: CheckCircle2, className: "text-success" },
  warn: { Icon: AlertTriangle, className: "text-warning" },
  fail: { Icon: XCircle, className: "text-destructive" },
  unknown: { Icon: CircleDashed, className: "text-text-faint" },
};

// On-demand voice health check. Calls the read-only `voice.diagnose` verb and
// renders the ordered pass/warn/fail checks in place — turning "enable it and
// hope" into a concrete report of where the pipeline breaks.
function VoiceDiagnostics() {
  const [result, setResult] = React.useState<VoiceDiagnoseActionResult | null>(
    null,
  );
  const [pending, startTransition] = React.useTransition();

  function run() {
    startTransition(async () => {
      setResult(await runVoiceDiagnostics());
    });
  }

  const report = result?.ok ? result.report : null;
  const failed = report?.checks.some((c) => c.status === "fail") ?? false;

  return (
    <section className="rounded-block border border-border-strong bg-muted/15 p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Activity className="size-4 text-text-faint" aria-hidden />
          <h4 className="font-pixel text-xs uppercase tracking-[0.16em] text-foreground">
            Test voice
          </h4>
        </div>
        <Button variant="secondary" size="sm" onClick={run} disabled={pending}>
          {pending ? (
            <Loader2 className="animate-(--animate-block-spin)" />
          ) : (
            <Activity className="size-4" aria-hidden />
          )}
          {pending ? "Checking..." : report ? "Re-run check" : "Run check"}
        </Button>
      </div>
      <p className="mt-1.5 text-sm text-text-secondary">
        Checks the server side of voice — plugin loaded, UDP port published,
        config written, socket bound — and shows exactly what players&apos;
        clients dial. The firewall / router can&apos;t be probed from here, so
        that stays a manual confirm.
      </p>

      {result && !result.ok ? (
        <p
          role="alert"
          className="mt-2.5 rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
        >
          {result.error}
        </p>
      ) : null}

      {report ? (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={failed ? "danger" : report.ok ? "success" : "muted"} size="sm">
              {failed ? "Problem found" : report.expected ? "Server side OK" : "Voice off"}
            </Badge>
            {report.expected ? (
              <span className="text-xs text-text-faint">
                Clients dial:{" "}
                <span className="font-mono text-text-secondary">
                  {report.effectiveVoiceHost}
                </span>
              </span>
            ) : null}
          </div>

          <ul className="space-y-2">
            {report.checks.map((check) => {
              const tone = CHECK_TONE[check.status];
              return (
                <li key={check.id} className="flex items-start gap-2">
                  <tone.Icon
                    className={cn("mt-0.5 size-4 shrink-0", tone.className)}
                    aria-hidden
                  />
                  <div className="min-w-0">
                    <p className="text-sm text-foreground">{check.label}</p>
                    <p className="text-xs text-text-secondary">{check.detail}</p>
                    {check.hint ? (
                      <p className="mt-0.5 text-xs text-text-faint">{check.hint}</p>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>

          {report.logLines.length > 0 ? (
            <details className="rounded-block border border-border-strong bg-background/40 px-2.5 py-2">
              <summary className="cursor-pointer text-xs uppercase tracking-[0.14em] text-text-faint">
                Voice log lines ({report.logLines.length})
              </summary>
              <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-2xs text-text-secondary">
                {report.logLines.join("\n")}
              </pre>
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
