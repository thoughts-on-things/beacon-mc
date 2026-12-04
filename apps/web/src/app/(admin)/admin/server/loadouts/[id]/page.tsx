import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Layers } from "lucide-react";

import { requireAdmin } from "@/lib/auth-guards";
import { rpc, RpcError } from "@/lib/rpc";
import { getServerInfo } from "@/lib/server-info";
import { PageHeader } from "@/components/app-chrome";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";

import { computeLoadoutDrift, computeOutOfBandEnvDrift } from "../types";
import { LoadoutEditor } from "./loadout-editor";

export const dynamic = "force-dynamic";

export default async function LoadoutEditPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const me = await requireAdmin();
  const { id } = await params;
  const requestId = crypto.randomUUID();

  // Pull everything the editor needs in one batch. worlds.list powers
  // the world picker (existing on-disk + staged worlds); loadouts.list
  // gives us this loadout's record plus the live state for the "current"
  // sidebar; system.managedEnv exposes the loader/MC target so the
  // editor's Modrinth search filters correctly.
  let loadError: string | null = null;
  let editorData: {
    loadout: Awaited<ReturnType<typeof rpc.call<"loadouts.list">>>["loadouts"][number];
    worlds: Awaited<ReturnType<typeof rpc.call<"worlds.list">>>;
    listed: Awaited<ReturnType<typeof rpc.call<"loadouts.list">>>;
    managedEnv: Awaited<ReturnType<typeof rpc.call<"system.managedEnv">>>;
  } | null = null;

  try {
    const [listed, worlds, managedEnv] = await Promise.all([
      rpc.call(
        "loadouts.list",
        {},
        { userId: me.session.user.id, requestId },
      ),
      rpc.call(
        "worlds.list",
        {},
        { userId: me.session.user.id, requestId },
      ),
      rpc.call(
        "system.managedEnv",
        {},
        { userId: me.session.user.id, requestId },
      ),
    ]);
    const loadout = listed.loadouts.find((l) => l.id === id);
    if (!loadout) notFound();
    editorData = { loadout, worlds, listed, managedEnv };
  } catch (err) {
    if (err && typeof err === "object" && "digest" in err) {
      // notFound() throws a digest the framework catches; re-throw.
      throw err;
    }
    loadError = err instanceof RpcError ? err.message : String(err);
  }

  if (loadError) {
    return (
      <section>
        <PageHeader
          eyebrow={
            <>
              <Layers className="size-3.5" /> Server
            </>
          }
          title="Edit loadout"
          description="Author worlds, mods, and config. Activate from the library."
          actions={
            <Button asChild variant="outline">
              <Link href="/admin/server/loadouts">
                <ArrowLeft className="size-4" /> All loadouts
              </Link>
            </Button>
          }
        />
        <Card>
          <CardHeader>
            <CardTitle>Couldn&apos;t load the editor</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="font-mono text-xs text-destructive">{loadError}</p>
          </CardContent>
        </Card>
      </section>
    );
  }

  if (!editorData) notFound();

  const isActive = editorData.listed.activeLoadoutId === editorData.loadout.id;
  // Honest sync state for the save bar: "in sync" only when the SAVED loadout
  // matches the last-applied state AND the live container hasn't been changed
  // out of band. A saved-but-unapplied edit must read as "not applied", not
  // "Live · in sync" — applying happens from the library, not here.
  const appliedDrift = isActive
    ? computeLoadoutDrift(editorData.loadout, editorData.listed.current)
    : null;
  const outOfBand = editorData.listed.current.containerAvailable
    ? computeOutOfBandEnvDrift(
        editorData.listed.current.managedEnv,
        editorData.listed.current.liveEnv,
      )
    : [];
  const appliedInSync =
    isActive &&
    editorData.listed.current.containerAvailable &&
    appliedDrift?.inSync === true &&
    outOfBand.length === 0;
  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Layers className="size-3.5" />
            <Link
              href="/admin/server/loadouts"
              className="hover:text-foreground"
            >
              Loadouts
            </Link>
            <span aria-hidden>·</span>
            <span>{isActive ? "Active" : "Editing"}</span>
          </>
        }
        title={editorData.loadout.name}
        description="Saving records the declared state without touching the live container; Apply reconciles the server to it."
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/server/loadouts">
              <ArrowLeft className="size-4" /> All loadouts
            </Link>
          </Button>
        }
      />

      <LoadoutEditor
        loadout={editorData.loadout}
        worlds={editorData.worlds.worlds.map((w) => ({
          name: w.name,
          active: w.active,
          status: w.status,
        }))}
        liveTarget={{
          mcVersion:
            editorData.managedEnv.containerEnv.VERSION ??
            editorData.managedEnv.overrides.VERSION ??
            getServerInfo().version,
          loaderId: editorData.managedEnv.activeLoaderId,
        }}
        isActive={isActive}
        appliedInSync={appliedInSync}
        current={{
          managedEnv: editorData.listed.current.managedEnv,
          liveEnv: editorData.listed.current.liveEnv,
          containerAvailable: editorData.listed.current.containerAvailable,
          appliedModConfig: editorData.listed.current.appliedModConfig,
        }}
      />
    </section>
  );
}
