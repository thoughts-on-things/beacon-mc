import { Layers, ShieldAlert } from "lucide-react";

import { requireAdmin } from "@/lib/auth-guards";
import { rpc, RpcError } from "@/lib/rpc";
import { PageHeader } from "@/components/app-chrome";
import { ManagedSettings } from "@/components/managed-settings";
import { managedSection } from "@/lib/managed-section";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";
import { DEFAULT_LOADER_ID, resolveActiveLoader } from "@beacon/shared/server-loader";

import { ActiveLoadoutCard } from "./active-loadout-card";
import { ApplyLoadoutButton, LoadoutRow } from "./loadout-row";
import { NewLoadoutButton } from "./new-loadout-button";
import { SaveCurrentButton } from "./save-current-button";
import { computeOutOfBandEnvDrift } from "./types";

export const dynamic = "force-dynamic";

export default async function ServerLoadoutsPage() {
  const me = await requireAdmin();
  const managed = managedSection("loadouts");

  let loadError: string | null = null;
  let listed: Awaited<ReturnType<typeof rpc.call<"loadouts.list">>> | null = null;
  try {
    listed = await rpc.call(
      "loadouts.list",
      {},
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
  } catch (err) {
    loadError = err instanceof RpcError ? err.message : String(err);
  }

  // The loader the dialogs warn against must be the one the container is
  // ACTUALLY running, so derive it from the live container env (falling back to
  // the last-applied cache when the container can't be inspected). Using
  // system.managedEnv's activeLoaderId here would resolve the effective *next*
  // loader (managed cache winning over live), which suppresses the destructive
  // notice when the container was recreated out of band onto a different TYPE.
  const runningLoaderId = listed
    ? resolveActiveLoader(
        listed.current.containerAvailable
          ? listed.current.liveEnv
          : listed.current.managedEnv,
      ).id
    : DEFAULT_LOADER_ID;

  const activeLoadout = listed
    ? (listed.loadouts.find((l) => l.id === listed.activeLoadoutId) ?? null)
    : null;
  const others = listed
    ? [...listed.loadouts]
        .filter((l) => l.id !== listed!.activeLoadoutId)
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];

  // Out-of-band detection: the live container vs the last-applied cache. Catches
  // the server being changed outside Beacon (e.g. a `docker compose up`
  // rebuilding the container from .env). Quiet when the container can't be
  // inspected — no false alarms on a stopped stack.
  const outOfBand =
    listed && listed.current.containerAvailable
      ? computeOutOfBandEnvDrift(
          listed.current.managedEnv,
          listed.current.liveEnv,
        )
      : [];
  const propertiesDrift = listed?.current.propertiesDrift ?? [];

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Layers className="size-3.5" /> Server
          </>
        }
        title="Loadouts"
        description={
          managed
            ? "Inspect the active server configuration and compare it with your saved loadouts."
            : "The active loadout is your server's live configuration — loader, version, world, mods, and gameplay rules. Edit it, then Apply to reconcile (a backup-gated recreate). Other setups are saved alternates you can switch to."
        }
        actions={!managed &&
          <div className="flex flex-wrap items-center gap-2">
            <NewLoadoutButton />
            <SaveCurrentButton
              defaultName={
                listed?.current.worldName
                  ? `${capitalise(listed.current.worldName)} loadout`
                  : undefined
              }
            />
          </div>
        }
      />
      <ManagedSettings managed={managed} subject="loadouts or the active server settings">
        {outOfBand.length > 0 || propertiesDrift.length > 0 ? (
          <Card className="mb-4 border-warning/55">
            <CardHeader>
              <CardTitle className="inline-flex items-center gap-2 text-warning">
                <ShieldAlert className="size-4" /> The running server doesn&apos;t
                match the applied configuration
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {outOfBand.length > 0 ? (
                <>
                  <p className="text-sm text-text-secondary">
                    Something outside Beacon recreated the Minecraft container —
                    typically a <code className="font-mono text-xs">docker compose
                    up</code> rebuilding it from <code className="font-mono text-xs">
                    .env</code> during a stack upgrade or restart. The values below
                    are live on the server but differ from what Beacon last applied:
                  </p>
                  <ul className="space-y-1 text-xs text-text-secondary">
                    {outOfBand.map((d) => (
                      <li key={d.key} className="font-mono">
                        {d.key}: <span className="text-warning">{d.live || "(unset)"}</span>{" "}
                        live · {d.applied || "(not declared)"} applied
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              {propertiesDrift.length > 0 ? (
                <>
                  <p className="text-sm text-text-secondary">
                    <code className="font-mono text-xs">server.properties</code>{" "}
                    on disk disagrees with the declared configuration (an
                    out-of-band file edit, or values from before Beacon managed
                    them). Applying rewrites these on the next boot:
                  </p>
                  <ul className="space-y-1 text-xs text-text-secondary">
                    {propertiesDrift.map((d) => (
                      <li key={d.property} className="font-mono">
                        {d.property}: <span className="text-warning">{d.file || "(unset)"}</span>{" "}
                        in file · {d.declared} declared
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              {activeLoadout && !managed ? (
                <div className="flex items-center gap-3 pt-1">
                  <ApplyLoadoutButton name={activeLoadout.name} />
                  <span className="text-xs text-text-faint">
                    Reconciles the server back to “{activeLoadout.name}” (backup-
                    gated recreate).
                  </span>
                </div>
              ) : null}
            </CardContent>
          </Card>
        ) : null}

        {loadError ? (
          <Card>
            <CardHeader>
              <CardTitle>Couldn&apos;t load configuration</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="font-mono text-xs text-destructive">{loadError}</p>
            </CardContent>
          </Card>
        ) : !listed ? null : (
          <div className="space-y-6">
            {activeLoadout ? (
              <ActiveLoadoutCard
                readOnly={!!managed}
                loadout={activeLoadout}
                current={listed.current}
                outOfBand={outOfBand.length > 0}
                runningLoaderId={runningLoaderId}
              />
            ) : (
              <Card>
                <CardContent className="py-8">
                  <EmptyState
                    icon={<Layers />}
                    title="No active configuration yet"
                    description={managed
                      ? "Set the active loadout in beacon.yaml."
                      : "Save the current server as a loadout, or create one and switch to it — it becomes your server's live configuration."}
                  />
                </CardContent>
              </Card>
            )}

            <section>
              <h2 className="mb-2 inline-flex items-center gap-2 font-pixel text-sm uppercase tracking-[0.16em] text-text-faint">
                <Layers className="size-4" aria-hidden /> Other setups
              </h2>
              {others.length === 0 ? (
                <Card>
                  <CardContent className="py-6">
                    <EmptyState
                      icon={<Layers />}
                      title="No other setups"
                      description={managed
                        ? "There are no other saved loadouts."
                        : "Save the current server or create a loadout to keep a swappable alternate — a creative world, a modded weekend, a vanilla fallback."}
                    />
                  </CardContent>
                </Card>
              ) : (
                <Card>
                  <CardContent>
                    <ul className="space-y-3">
                      {others.map((loadout) => (
                        <LoadoutRow
                          key={loadout.id}
                          readOnly={!!managed}
                          loadout={loadout}
                          current={listed!.current}
                          isActive={false}
                          runningLoaderId={runningLoaderId}
                        />
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              )}
            </section>
          </div>
        )}
      </ManagedSettings>
    </section>
  );
}

function capitalise(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}
