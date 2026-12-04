"use client";

import * as React from "react";
import { AlertCircle, Check, Loader2 } from "lucide-react";

import {
  CHAT_ANNOUNCER_INTERVAL_MAX,
  CHAT_ANNOUNCER_INTERVAL_MIN,
  CHAT_ANNOUNCER_MESSAGE_MAX,
  type ChatAnnouncerConfig,
} from "@beacon/shared/chat-announcer-service";
import { saveChatAnnouncer } from "@/lib/actions/chat-announcer";
import { Field, Input, Switch } from "@thoughts-on-things/beacon-ui";

const SAVE_DEBOUNCE_MS = 600;

type SaveStatus = "idle" | "saving" | "saved" | "error";

export function ChatAnnouncerPanel({
  config: initial,
}: {
  config: ChatAnnouncerConfig;
}) {
  const [config, setConfig] = React.useState<ChatAnnouncerConfig>(initial);
  const [status, setStatus] = React.useState<SaveStatus>("idle");
  const [error, setError] = React.useState<string | null>(null);
  const firstRender = React.useRef(true);

  React.useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    setStatus("saving");
    const timer = setTimeout(() => {
      void (async () => {
        const res = await saveChatAnnouncer(config);
        if (res.ok) {
          setStatus("saved");
          setError(null);
        } else {
          setStatus("error");
          setError(res.error);
        }
      })();
    }, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [config]);

  const update = (patch: Partial<ChatAnnouncerConfig>) =>
    setConfig((current) => ({ ...current, ...patch }));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 rounded-block border border-border/60 bg-muted/30 px-3 py-2.5">
        <div>
          <p className="text-sm font-medium text-text-secondary">
            Announce Beacon in-game
          </p>
          <p className="text-xs text-text-faint">
            Posts only while players are online.
          </p>
        </div>
        <Switch
          checked={config.enabled}
          onCheckedChange={(v) => update({ enabled: v })}
        />
      </div>

      {config.enabled ? (
        <div className="space-y-4">
          <Field
            label="Interval"
            htmlFor="chat-announcer-interval"
            hint="Minutes between announcements. Changes apply within a minute."
          >
            <Input
              id="chat-announcer-interval"
              type="number"
              min={CHAT_ANNOUNCER_INTERVAL_MIN}
              max={CHAT_ANNOUNCER_INTERVAL_MAX}
              step={5}
              value={config.intervalMinutes}
              onChange={(e) => {
                const value = Number(e.target.value);
                if (Number.isFinite(value)) update({ intervalMinutes: value });
              }}
            />
          </Field>

          <Field
            label="Message"
            htmlFor="chat-announcer-message"
            hint="Tokens: {online}, {max}, {version}, {tps}, {url}."
          >
            <Input
              id="chat-announcer-message"
              maxLength={CHAT_ANNOUNCER_MESSAGE_MAX}
              value={config.message}
              onChange={(e) => update({ message: e.target.value })}
            />
          </Field>

          <div className="flex items-center justify-between gap-3 rounded-block border border-border/60 bg-muted/30 px-3 py-2.5">
            <div>
              <p className="text-sm font-medium text-text-secondary">Mention commands</p>
              <p className="text-xs text-text-faint">
                Appends “Type !help for commands” when in-game commands are on.
              </p>
            </div>
            <Switch
              checked={config.announceCommands}
              onCheckedChange={(v) => update({ announceCommands: v })}
            />
          </div>
        </div>
      ) : null}

      <div className="flex justify-end">
        {status === "saving" ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-text-faint">
            <Loader2 className="size-3.5 animate-(--animate-block-spin)" />
            Saving...
          </span>
        ) : status === "saved" ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-success">
            <Check className="size-3.5" />
            Saved
          </span>
        ) : status === "error" ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-destructive">
            <AlertCircle className="size-3.5 shrink-0" />
            {error ?? "Could not save."}
          </span>
        ) : null}
      </div>
    </div>
  );
}
