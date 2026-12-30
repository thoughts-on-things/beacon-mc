import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Layers } from "lucide-react";

import { SERVER_SETTINGS } from "@beacon/shared/server-env-spec";
import { ManagedSettings } from "@/components/managed-settings";
import { managedSection } from "@/lib/managed-section";
import { SettingsSummary } from "@/components/settings-summary";
import { requireAdmin } from "@/lib/auth-guards";
import { rpc, RpcError } from "@/lib/rpc";
import { getServerInfo } from "@/lib/server-info";
import { PageHeader } from "@/components/app-chrome";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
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
  const managed = managedSection("loadouts");
  const { id } = await params;
  const ctx = { userId: me.session.user.id, requestId: crypto.randomUUID() };

  // The read-only view only needs the saved loadout, even when the live
  // container and world picker are unavailable.
  let data;
  try {
    data = await Promise.all([
      rpc.call("loadouts.list", {}, ctx),
      managed ? null : rpc.call("worlds.list", {}, ctx),
      managed ? null : rpc.call("system.managedEnv", {}, ctx),
    ]);
  } catch (err) {
    const loadError = err instanceof RpcError ? err.message : String(err);
    return (
      <section>
        <PageHeader
          eyebrow={
            <>
              <Layers className="size-3.5" /> Server
            </>
          }
          title={managed ? "Loadout" : "Edit loadout"}
          description={managed ? "Saved server configuration" : "Author worlds, mods, and config. Activate from the library."}
          actions={
            <Button asChild variant="outline">
              <Link href="/admin/server/loadouts">
                <ArrowLeft className="size-4" /> All loadouts
              </Link>
            </Button>
          }
        />
        <ManagedSettings managed={managed} subject="this loadout" layout="card">
          <CardHeader>
            <CardTitle>Couldn&apos;t load the configuration</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="font-mono text-xs text-destructive">{loadError}</p>
          </CardContent>
        </ManagedSettings>
      </section>
    );
  }

  const [listed, worlds, managedEnv] = data;
  const loadout = listed.loadouts.find((item) => item.id === id);
  if (!loadout) notFound();

  if (managed) {
    const labels = new Map<string, string>(SERVER_SETTINGS.map((s) => [s.envKey, s.label]));
    labels.set("TYPE", "Loader");
    labels.set("VERSION", "Minecraft version");
    return (
      <section>
        <PageHeader
          eyebrow={<Link href="/admin/server/loadouts">Loadouts</Link>}
          title={loadout.name}
          description={loadout.description ?? "Saved server configuration"}
          actions={
            <Button asChild variant="outline">
              <Link href="/admin/server/loadouts">
                <ArrowLeft className="size-4" aria-hidden /> All loadouts
              </Link>
            </Button>
          }
        />
        <ManagedSettings managed={managed} subject="this loadout" layout="card">
          <CardHeader>
            <CardTitle>Server settings</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <SettingsSummary values={{
              Status: listed.activeLoadoutId === id ? "Active" : "Inactive",
              World: loadout.worldName,
              ...Object.fromEntries(Object.entries(loadout.env).map(([key, value]) => [
                labels.has(key) ? `${labels.get(key)} (${key})` : key, value,
              ])),
            }} />
            <Button asChild variant="outline" size="sm">
              <Link href={`/admin/server/mods?loadout=${encodeURIComponent(id)}`}>
                View mods and client pack
              </Link>
            </Button>
          </CardContent>
        </ManagedSettings>
      </section>
    );
  }

  if (!worlds || !managedEnv) notFound();

  const isActive = listed.activeLoadoutId === id;
  // Honest sync state for the save bar: "in sync" only when the SAVED loadout
  // matches the last-applied state AND the live container hasn't been changed
  // out of band. A saved-but-unapplied edit must read as "not applied", not
  // "Live · in sync" — applying happens from the library, not here.
  const appliedDrift = isActive
    ? computeLoadoutDrift(loadout, listed.current)
    : null;
  const outOfBand = listed.current.containerAvailable
    ? computeOutOfBandEnvDrift(
        listed.current.managedEnv,
        listed.current.liveEnv,
      )
    : [];
  const appliedInSync =
    isActive &&
    listed.current.containerAvailable &&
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
        title={loadout.name}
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
        loadout={loadout}
        worlds={worlds.worlds.map((w) => ({
          name: w.name,
          active: w.active,
          status: w.status,
        }))}
        liveTarget={{
          mcVersion:
            managedEnv.containerEnv.VERSION ??
            managedEnv.overrides.VERSION ??
            getServerInfo().version,
          loaderId: managedEnv.activeLoaderId,
        }}
        isActive={isActive}
        appliedInSync={appliedInSync}
        current={{
          managedEnv: listed.current.managedEnv,
          liveEnv: listed.current.liveEnv,
          containerAvailable: listed.current.containerAvailable,
          appliedModConfig: listed.current.appliedModConfig,
        }}
      />
    </section>
  );
}
