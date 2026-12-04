"use client";

import { useActionState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight, TriangleAlert } from "lucide-react";

import type { ManagementView } from "@thoughts-on-things/beacon-protocol/management";
import { atlasListedState } from "@/lib/atlas-settings-state";
import { setAtlasEnabled } from "@/lib/actions/settings";
import { INITIAL_SETTINGS_SAVE } from "@/lib/actions/settings-state";
import { FormAlert } from "@/components/form-alert";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Label,
  StatusDot,
  Switch,
} from "@thoughts-on-things/beacon-ui";

export function DirectoryListingForm({
  configured,
  initialListed,
  view,
}: {
  configured: boolean;
  initialListed: boolean;
  view: ManagementView | null;
}) {
  const [state, action, pending] = useActionState(
    setAtlasEnabled,
    INITIAL_SETTINGS_SAVE,
  );
  const savedListed = atlasListedState(initialListed, state);
  const atlasListed =
    state.ok && typeof state.atlas?.listed === "boolean"
      ? state.atlas.listed
      : view?.listed ?? initialListed;
  const isLive =
    Boolean(atlasListed) &&
    view?.status === "active" &&
    Boolean(view?.snapshot);

  return (
    <form action={action} className="mt-4">
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1.5">
              <CardTitle>Directory listing</CardTitle>
              <CardDescription>
                Publish or hide this beacon on Atlas. Access mode is set on the
                Profile tab.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2.5 rounded-block border border-border-strong bg-muted/30 px-3 py-2 shadow-(--shadow-block-sm)">
              <Switch
                key={savedListed ? "listed" : "hidden"}
                id="enabled"
                name="enabled"
                defaultChecked={savedListed}
                disabled={!configured || pending}
              />
              <Label
                htmlFor="enabled"
                className="cursor-pointer font-pixel text-xs font-semibold uppercase tracking-[0.16em] text-text-secondary"
              >
                Listed
              </Label>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex flex-wrap gap-6">
              <StateField label="On Atlas">
                <span className="inline-flex items-center gap-2">
                  <StatusDot tone={isLive ? "online" : "neutral"} />
                  <span className="text-sm text-text-secondary">
                    {isLive
                      ? "Live"
                      : atlasListed
                        ? "Listed, waiting for heartbeat"
                        : "Hidden"}
                  </span>
                </span>
              </StateField>
              {view ? (
                <StateField label="Status">
                  <Badge tone={view.status === "active" ? "success" : "muted"}>
                    {view.status.replace(/_/g, " ")}
                  </Badge>
                </StateField>
              ) : null}
              {view ? (
                <StateField label="Access">
                  <Badge tone={view.profile.joinPolicy === "open" ? "warning" : "muted"}>
                    {view.profile.joinPolicy === "open"
                      ? "Open access"
                      : "Invite code"}
                  </Badge>
                </StateField>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              {isLive && view?.profileUrl ? (
                <Button asChild size="sm" variant="ghost">
                  <a href={view.profileUrl} target="_blank" rel="noreferrer">
                    View on Atlas
                    <ArrowUpRight />
                  </a>
                </Button>
              ) : null}
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                disabled={!configured || pending}
              >
                {pending ? "Saving..." : "Apply"}
              </Button>
            </div>
          </div>
          {state.savedAt !== 0 ? (
            state.ok ? (
              <FormAlert tone="success">Saved.</FormAlert>
            ) : (
              <FormAlert tone="error">
                {state.error ?? "Save failed."}
              </FormAlert>
            )
          ) : null}
          {view?.profile.joinPolicy === "open" ? (
            <OpenJoinNotice isLive={isLive} />
          ) : null}
        </CardContent>
      </Card>
    </form>
  );
}

function StateField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <p className="font-pixel text-2xs font-semibold uppercase tracking-[0.16em] text-text-faint">
        {label}
      </p>
      {children}
    </div>
  );
}

function OpenJoinNotice({ isLive }: { isLive: boolean }) {
  return (
    <div className="flex flex-col gap-3 rounded-block border border-warning/45 bg-warning/10 p-3.5 shadow-(--shadow-block-sm) sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-2.5">
        <TriangleAlert
          className="mt-0.5 size-4 shrink-0 text-warning"
          aria-hidden
        />
        <p className="max-w-3xl text-sm leading-relaxed text-text-secondary">
          {isLive
            ? "Open access is active. Verified Atlas visitors are approved automatically."
            : "Open access starts when the listing is live."}
        </p>
      </div>
      <Button asChild size="sm" variant="outline" className="self-start">
        <Link href="/admin/atlas/profile">Review access</Link>
      </Button>
    </div>
  );
}
