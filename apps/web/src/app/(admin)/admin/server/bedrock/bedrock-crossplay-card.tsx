"use client";

import * as React from "react";
import { AlertTriangle, Link2, Network, Users } from "lucide-react";

import type { VerbOutput } from "@beacon/shared/rpc";
import { Badge, CopyButton, StatusDot, Switch } from "@thoughts-on-things/beacon-ui";

import { Fact, FeatureApplyDialog } from "@/components/server-feature-toggle";
import {
  applyBedrockCrossplay,
  type BedrockApplyActionResult,
} from "@/lib/actions/bedrock";

type BedrockState = VerbOutput<"bedrock.get">;

const GEYSER_LINK_URL = "https://link.geysermc.org/";

export function BedrockCrossplayPanel({
  bedrock,
  readOnly,
}: {
  bedrock: BedrockState;
  readOnly: boolean;
}) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [target, setTarget] = React.useState(bedrock.enabled);
  const [delaySeconds, setDelaySeconds] = React.useState("30");
  const [warningMessage, setWarningMessage] = React.useState("");
  const [result, setResult] = React.useState<BedrockApplyActionResult | null>(
    null,
  );
  const [pending, startTransition] = React.useTransition();

  const pendingApply = bedrock.enabled !== bedrock.applied;
  const status: {
    label: string;
    tone: React.ComponentProps<typeof StatusDot>["tone"];
  } =
    !readOnly && (bedrock.operationInFlight || pendingApply)
      ? { label: "Applying", tone: "warning" }
      : bedrock.enabled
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
      const res = await applyBedrockCrossplay(null, fd);
      // A real apply redirects to the activity view, so we only land here on
      // a no-op or an error.
      setResult(res);
      if (res.ok) setConfirmOpen(false);
    });
  }

  // Turning it off stays possible after a loader switch left it on.
  const toggleDisabled =
    (!bedrock.compatible && !bedrock.enabled) ||
    bedrock.operationInFlight ||
    pending;
  const portSpec = `${bedrock.bedrockPort}/udp`;

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <StatusDot tone={status.tone} />
            <span className="font-pixel text-sm uppercase tracking-[0.14em] text-foreground">
              Crossplay
            </span>
            <Badge tone={bedrock.enabled ? "success" : "muted"} size="sm">
              {status.label}
            </Badge>
          </div>
          <p className="mt-1.5 text-sm text-text-secondary">
            Bedrock players join the same world as Java players. Beacon
            downloads the latest Geyser, Floodgate and ViaVersion on every apply,
            so they keep up with new Minecraft releases. While it&apos;s on,
            signed-chat enforcement is off so Bedrock players can chat.
          </p>
        </div>
        {!readOnly ? (
          <Switch
            checked={bedrock.enabled}
            onCheckedChange={requestToggle}
            disabled={toggleDisabled}
            aria-label={
              bedrock.enabled
                ? "Disable Bedrock crossplay"
                : "Enable Bedrock crossplay"
            }
          />
        ) : null}
      </div>

      {readOnly && pendingApply ? (
        <p className="text-sm text-warning">
          The running server differs from the saved loadout.
        </p>
      ) : null}

      {!bedrock.compatible ? (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-block border border-warning/55 bg-warning/12 px-3 py-2 text-sm text-warning"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            {bedrock.reason} This server runs {bedrock.loaderLabel}.
          </span>
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Fact label="Plugins" value="Geyser, Floodgate, ViaVersion" />
            <Fact label="Bedrock port" value={portSpec} mono />
            <Fact
              label="Bedrock address"
              value={bedrock.publicHost ?? "Your server's address"}
              mono={bedrock.publicHost !== null}
            />
          </dl>

          <section className="rounded-block border border-border-strong bg-muted/15 p-3">
            <div className="flex items-center gap-2">
              <Network className="size-4 text-text-faint" aria-hidden />
              <h4 className="font-pixel text-xs uppercase tracking-[0.16em] text-foreground">
                Open the Bedrock port
              </h4>
            </div>
            <p className="mt-1.5 text-sm text-text-secondary">
              Bedrock connects over <span className="font-mono">{portSpec}</span>,
              a separate UDP port from the Java game port. Open it on the host
              firewall <em>and</em> any cloud security group or home router.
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
                opens the game, voice and Bedrock ports via ufw
              </span>
            </div>
          </section>

          <section className="rounded-block border border-border-strong bg-muted/15 p-3">
            <div className="flex items-center gap-2">
              <Users className="size-4 text-text-faint" aria-hidden />
              <h4 className="font-pixel text-xs uppercase tracking-[0.16em] text-foreground">
                Players
              </h4>
            </div>
            <p className="mt-1.5 text-sm text-text-secondary">
              In Minecraft for phones or Windows, players open{" "}
              <span className="text-foreground">Play → Servers → Add Server</span>{" "}
              and enter the address and port{" "}
              <span className="font-mono">{bedrock.bedrockPort}</span>. Xbox,
              PlayStation and Switch can&apos;t add custom servers without a
              workaround.
            </p>
            <div className="mt-2.5 flex items-start gap-2 rounded-block border border-border-strong bg-background/40 px-2.5 py-2">
              <Link2 className="mt-0.5 size-4 shrink-0 text-text-faint" aria-hidden />
              <p className="text-xs text-text-secondary">
                <span className="font-medium text-foreground">
                  How Bedrock players get in:
                </span>{" "}
                with crossplay on, a friend without Minecraft Java signs in to
                Beacon with their Xbox account through the usual invite or sign-in
                link. Once approved they&apos;re on the allowlist as{" "}
                <span className="font-mono text-foreground">.Gamertag</span>.
                Anyone who owns Java signs in as their Java player; to use that
                identity from Bedrock too, they can link the two at{" "}
                <a
                  href={GEYSER_LINK_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="text-foreground underline underline-offset-2"
                >
                  link.geysermc.org
                </a>
                .
              </p>
            </div>
          </section>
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
          Bedrock crossplay is already {bedrock.enabled ? "on" : "off"}.
        </p>
      ) : null}

      <FeatureApplyDialog
        open={!readOnly && confirmOpen}
        onOpenChange={(next) => {
          setConfirmOpen(next);
          if (!next) setTarget(bedrock.enabled);
        }}
        enabling={target}
        title={target ? "Enable Bedrock crossplay" : "Disable Bedrock crossplay"}
        description={
          target
            ? "Beacon adds Geyser, Floodgate and ViaVersion to the server, turns off signed-chat enforcement (Bedrock can't sign chat), backs up the world, and recreates the container so they load. Players online will be disconnected."
            : "Beacon removes Geyser, Floodgate and ViaVersion, backs up the world, and recreates the container. Players online will be disconnected."
        }
        delaySeconds={delaySeconds}
        onDelayChange={setDelaySeconds}
        warningMessage={warningMessage}
        onWarningChange={setWarningMessage}
        warningPlaceholder="Restarting to enable Bedrock crossplay — back in a minute."
        submitLabel={target ? "Enable crossplay" : "Disable crossplay"}
        onSubmit={submit}
        pending={pending}
        error={result && !result.ok ? result.error : null}
      />
    </div>
  );
}
