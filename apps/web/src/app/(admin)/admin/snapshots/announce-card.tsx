"use client";

import * as React from "react";
import { AlertCircle, Check, Loader2, Megaphone } from "lucide-react";

import type { BackupAnnounce } from "@beacon/shared/backup-policy-service";
import { saveAnnounce } from "@/lib/actions/snapshot-announce";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Input,
  Switch,
} from "@thoughts-on-things/beacon-ui";

const SAVE_DEBOUNCE_MS = 600;

type SaveStatus = "idle" | "saving" | "saved" | "error";

export function AnnounceCard({
  announce: initial,
}: {
  announce: BackupAnnounce;
}) {
  const [announce, setAnnounce] = React.useState<BackupAnnounce>(initial);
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
        const res = await saveAnnounce(announce);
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
  }, [announce]);

  const update = (patch: Partial<BackupAnnounce>) =>
    setAnnounce((a) => ({ ...a, ...patch }));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="inline-flex items-center gap-2">
          <Megaphone className="size-4 text-text-faint" /> Announcements
        </CardTitle>
        <CardDescription>
          In-game chat messages posted when manual or scheduled snapshots start
          and finish.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-3 rounded-block border border-border/60 bg-muted/30 px-3 py-2.5">
          <div>
            <p className="text-sm font-medium text-text-secondary">
              Announce snapshots in-game
            </p>
            <p className="text-xs text-text-faint">
              Applies to every snapshot: scheduled or manual.
            </p>
          </div>
          <Switch
            checked={announce.enabled}
            onCheckedChange={(v) => update({ enabled: v })}
          />
        </div>

        {announce.enabled ? (
          <div className="space-y-4">
            <Field
              label="Start message"
              htmlFor="announce-start"
              optional
              hint="Posted when a snapshot begins. Leave blank to skip it."
            >
              <Input
                id="announce-start"
                maxLength={200}
                value={announce.startMessage}
                onChange={(e) => update({ startMessage: e.target.value })}
                placeholder="Server snapshot starting..."
              />
            </Field>

            <Field
              label="Finish message"
              htmlFor="announce-finish"
              optional
              hint="Posted when a snapshot completes. Leave blank to skip it."
            >
              <Input
                id="announce-finish"
                maxLength={200}
                value={announce.finishMessage}
                onChange={(e) => update({ finishMessage: e.target.value })}
                placeholder="Server snapshot complete."
              />
            </Field>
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
      </CardContent>
    </Card>
  );
}
