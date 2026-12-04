"use client";

import { useActionState } from "react";
import { Map as MapIcon } from "lucide-react";

import { setAtlasMapPublish } from "@/lib/actions/settings";
import { INITIAL_SETTINGS_SAVE } from "@/lib/actions/settings-state";
import { FormAlert } from "@/components/form-alert";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Label,
  Switch,
} from "@thoughts-on-things/beacon-ui";

/** Explicit opt-in for the public, Beacon-hosted Vantage data plane. */
export function MapPublishForm({
  configured,
  initialEnabled,
  initialPublishMap,
}: {
  configured: boolean;
  initialEnabled: boolean;
  initialPublishMap: boolean;
}) {
  const [state, action, pending] = useActionState(
    setAtlasMapPublish,
    INITIAL_SETTINGS_SAVE,
  );

  return (
    <form action={action} className="mt-4">
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1.5">
              <CardTitle>
                <MapIcon className="mr-1.5 inline size-4 align-[-2px]" />
                Vantage world stream
              </CardTitle>
              <CardDescription>
                Let Atlas visitors explore this world directly from your live
                Vantage renderer. Atlas stores no tiles or thumbnails; terrain
                streams from this Beacon only while it is available.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2.5 rounded-block border border-border-strong bg-muted/30 px-3 py-2 shadow-(--shadow-block-sm)">
              <Switch
                key={initialPublishMap ? "on" : "off"}
                id="publishMap"
                name="publishMap"
                defaultChecked={initialPublishMap}
                disabled={!configured || !initialEnabled || pending}
              />
              <Label
                htmlFor="publishMap"
                className="cursor-pointer font-pixel text-xs font-semibold uppercase tracking-[0.16em] text-text-secondary"
              >
                Public
              </Label>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="max-w-2xl text-sm text-text-muted">
              {initialPublishMap
                ? "Atlas advertises the live Vantage endpoint; baking, cache, and bandwidth stay on this Beacon."
                : initialEnabled
                  ? "Off — the public profile uses its lightweight illustrated backdrop."
                  : "Enable the directory listing above before publishing the world."}
            </p>
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              disabled={!configured || !initialEnabled || pending}
            >
              {pending ? "Saving..." : "Apply"}
            </Button>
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
        </CardContent>
      </Card>
    </form>
  );
}
