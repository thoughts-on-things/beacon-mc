"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  FileCog,
  Layers,
  Loader2,
  Package,
  Save,
  ShieldAlert,
} from "lucide-react";

import {
  SERVER_LOADERS,
  getLoaderByType,
  loaderSupports,
  type ServerLoader,
} from "@beacon/shared/server-loader";
import { isClientPackLoader, serializeClientMods } from "@beacon/shared/client-pack";
import type { ModProviderId } from "@beacon/shared/mod-provider";
import {
  parseServerModsSelection,
  serializeServerModsSelection,
  serverModKey,
} from "@beacon/shared/server-mods-service";
import {
  modConfigEqual,
  sanitizeLoadoutModConfig,
  type LoadoutModConfig,
} from "@beacon/shared/mod-config";

import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";
import { StatusDot } from "@thoughts-on-things/beacon-ui";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@thoughts-on-things/beacon-ui";
import { TooltipProvider } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

import { saveLoadout } from "@/lib/actions/loadouts";
import {
  ServerModSelector,
  type ServerModSelectorState,
} from "@/components/server-mods/server-mod-selector";
import type { StagedServerMod } from "@/components/server-mods/server-mod-view";

import {
  ClientModsSection,
  type ClientPackState,
} from "../loadouts/[id]/client-mods-section";
import { ModConfigSection } from "../loadouts/[id]/mod-config-section";
import { SavedMods } from "./saved-mods";
import { ModUpdatesPanel } from "./mod-updates-panel";
import { ModsApplyBar } from "./mods-apply-bar";
import {
  modNoun,
  type LoadoutSummary,
  type ModsCatalog,
  type ModsTarget,
  type ModsUpdate,
} from "./types";

// The central mods hub. A loadout switcher scopes every mod surface to ONE
// loadout (default: the active one); tabs split server mods from the client
// pack. Mods are still owned by the loadout — saving writes through
// `loadouts.save`; for the active loadout an Apply reconciles the running
// server. The loadout editor links here instead of carrying its own copies.
export function ModsHub({
  readOnly,
  caller,
  loadouts,
  activeLoadoutId,
  liveTarget,
  runningModsEnv,
  containerAvailable,
  shareBaseUrl,
  initialLoadoutId,
  initialCatalog,
}: {
  readOnly: boolean;
  caller: { userId: string };
  loadouts: LoadoutSummary[];
  activeLoadoutId: string | null;
  liveTarget: { mcVersion: string; loaderId: string };
  runningModsEnv: string;
  containerAvailable: boolean;
  shareBaseUrl: string;
  initialLoadoutId: string;
  // The active loadout's catalog (server-loaded). Other loadouts are fetched
  // on demand when selected.
  initialCatalog: ModsCatalog | null;
}) {
  const [selectedId, setSelectedId] = React.useState(initialLoadoutId);
  const dirtyRef = React.useRef(false);

  const selected =
    loadouts.find((l) => l.id === selectedId) ?? loadouts[0] ?? null;

  const switchTo = React.useCallback((id: string) => {
    if (
      dirtyRef.current &&
      !window.confirm("Discard unsaved mod changes and switch loadout?")
    ) {
      return;
    }
    dirtyRef.current = false;
    setSelectedId(id);
  }, []);

  if (!selected) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-sm text-text-secondary">
          {readOnly ? "No loadouts yet. Add one in beacon.yaml." : (
            <>
              No loadouts yet. Create one from the{" "}
              <Link href="/admin/server/loadouts" className="text-primary underline">
                Loadouts library
              </Link>
              .
            </>
          )}
        </CardContent>
      </Card>
    );
  }

  const isActive = selected.id === activeLoadoutId;

  return (
    <TooltipProvider delayDuration={200}>
      <div className="space-y-5">
        <LoadoutSwitcher
          readOnly={readOnly}
          loadouts={loadouts}
          selectedId={selected.id}
          activeLoadoutId={activeLoadoutId}
          onSwitch={switchTo}
        />

        {/* Keyed remount: switching loadouts loads the new one's saved state
            cleanly, with no stale draft to reconcile. */}
        <LoadoutMods
          readOnly={readOnly}
          key={readOnly ? `${selected.id}:${selected.updatedAt}` : selected.id}
          caller={caller}
          loadout={selected}
          isActive={isActive}
          target={deriveTarget(selected, liveTarget)}
          runningModsEnv={runningModsEnv}
          containerAvailable={containerAvailable}
          shareBaseUrl={shareBaseUrl}
          initialCatalog={selected.id === initialLoadoutId ? initialCatalog : null}
          onDirtyChange={(d) => {
            dirtyRef.current = d;
          }}
        />
      </div>
    </TooltipProvider>
  );
}

function LoadoutSwitcher({
  readOnly,
  loadouts,
  selectedId,
  activeLoadoutId,
  onSwitch,
}: {
  loadouts: LoadoutSummary[];
  readOnly: boolean;
  selectedId: string;
  activeLoadoutId: string | null;
  onSwitch: (id: string) => void;
}) {
  return (
    <div className={cn(
      "flex flex-wrap items-center gap-x-3 gap-y-2",
      !readOnly && "animate-fade-in rounded-block border border-border-strong bg-card p-3 shadow-(--shadow-block-md)",
    )}>
      <span className="sr-only items-center gap-2 font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint sm:not-sr-only sm:inline-flex">
        <Layers className="size-3.5" aria-hidden /> Loadout
      </span>
      <NativeSelect
        aria-label="Select loadout"
        value={selectedId}
        onChange={(e) => onSwitch(e.target.value)}
        className="sm:max-w-[16rem]"
      >
        {loadouts.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
            {l.id === activeLoadoutId && l.id !== selectedId ? " (active)" : ""}
          </option>
        ))}
      </NativeSelect>
      {selectedId === activeLoadoutId ? (
        <Badge tone="success" size="sm">
          <CheckCircle2 className="mr-1 size-3" aria-hidden /> Active
        </Badge>
      ) : (
        <Badge tone="muted" size="sm">
          {readOnly ? "Inactive" : "Draft — activate to run it"}
        </Badge>
      )}
      <Button asChild variant="ghost" size="sm" className={cn("ml-auto", readOnly && "text-info")}>
        <Link href={`/admin/server/loadouts/${selectedId}`}>
          <Boxes className="size-4" aria-hidden />
          {readOnly ? "View loadout settings" : "Edit loadout settings"}
        </Link>
      </Button>
    </div>
  );
}

type LoadoutModsProps = {
  caller: { userId: string };
  loadout: LoadoutSummary;
  readOnly: boolean;
  isActive: boolean;
  target: ModsTarget;
  runningModsEnv: string;
  containerAvailable: boolean;
  shareBaseUrl: string;
  initialCatalog: ModsCatalog | null;
  onDirtyChange: (dirty: boolean) => void;
};

function LoadoutMods({ readOnly, initialCatalog, ...props }: LoadoutModsProps) {
  const { loadout } = props;
  const [catalog, setCatalog] = React.useState<ModsCatalog | null>(
    initialCatalog,
  );
  // Fetch the selected loadout's catalog (for the Updates panel) when it wasn't
  // server-provided — i.e. for any non-active loadout, and after a save.
  const loadCatalog = React.useCallback(() => {
    void fetch("/api/admin/mods/catalog", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ loadoutId: loadout.id }),
    })
      .then((res) => (res.ok ? (res.json() as Promise<ModsCatalog>) : null))
      .then((data) => {
        if (data && Array.isArray(data.entries)) setCatalog(data);
      })
      .catch(() => {});
  }, [loadout.id]);

  React.useEffect(() => {
    if (!initialCatalog) loadCatalog();
  }, [initialCatalog, loadCatalog]);

  if (readOnly) {
    return <SavedMods loadout={loadout} target={props.target} catalog={catalog} />;
  }
  return <ModEditor {...props} catalog={catalog} loadCatalog={loadCatalog} />;
}

function ModEditor({
  caller,
  loadout,
  isActive,
  target,
  runningModsEnv,
  containerAvailable,
  shareBaseUrl,
  catalog,
  loadCatalog,
  onDirtyChange,
}: Omit<LoadoutModsProps, "readOnly" | "initialCatalog"> & {
  catalog: ModsCatalog | null;
  loadCatalog: () => void;
}) {
  const router = useRouter();
  const [modsEnv, setModsEnv] = React.useState(loadout.modsEnv);
  const [modConfig, setModConfig] = React.useState<LoadoutModConfig>(
    () => loadout.modConfig,
  );
  const [clientPack, setClientPack] = React.useState<ClientPackState>(() =>
    toClientPackState(loadout),
  );
  const [selector, setSelector] = React.useState<ServerModSelectorState | null>(
    null,
  );
  const [pending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);

  const patchClientPack = React.useCallback(
    (patch: Partial<ClientPackState>) =>
      setClientPack((prev) => ({ ...prev, ...patch })),
    [],
  );

  const modConfigDirty = React.useMemo(() => {
    try {
      return !modConfigEqual(sanitizeLoadoutModConfig(modConfig), loadout.modConfig);
    } catch {
      return true;
    }
  }, [modConfig, loadout.modConfig]);

  const clientPackDirty =
    serializeClientMods(clientPack.clientMods) !==
      serializeClientMods(loadout.clientMods) ||
    clientPack.clientLoader !== loadout.clientLoader ||
    clientPack.clientLoaderVersion !== loadout.clientLoaderVersion ||
    clientPack.shared !== loadout.shared ||
    (clientPack.clientPackName ?? null) !== loadout.clientPackName ||
    (clientPack.clientPackSummary ?? null) !== loadout.clientPackSummary;

  const dirty = modsEnv !== loadout.modsEnv || modConfigDirty || clientPackDirty;

  React.useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  const stageVersion = React.useCallback((update: ModsUpdate) => {
    setModsEnv((prev) =>
      setEntryVersion(prev, update.provider, update.slug, update.toVersionId),
    );
  }, []);

  function handleSave() {
    setError(null);
    startTransition(async () => {
      const result = await saveLoadout({
        id: loadout.id,
        name: loadout.name,
        description: loadout.description,
        worldName: loadout.worldName,
        env: loadout.env,
        modsEnv,
        modConfig,
        clientMods: clientPack.clientMods,
        // Only a vanilla-family server carries a client-loader override; a
        // mod-loader server derives its pack from TYPE.
        clientLoader:
          !isClientPackLoader(target.loaderId) &&
          isClientPackLoader(clientPack.clientLoader)
            ? clientPack.clientLoader
            : "",
        clientLoaderVersion: clientPack.clientLoaderVersion,
        shared: clientPack.shared,
        clientPackName: clientPack.clientPackName,
        clientPackSummary: clientPack.clientPackSummary,
      });
      if (result.ok) {
        // Collapse the draft onto the shape the server actually persists — it
        // trims the pack name/summary/loader-version (whitespace-only → null)
        // and clears a mod-loader server's clientLoader. router.refresh() does
        // NOT remount this keyed component, so without mirroring that
        // normalization here the draft would read "dirty" forever (and, for the
        // active loadout, keep Apply disabled).
        setModConfig(sanitizeLoadoutModConfig(modConfig));
        setClientPack((prev) => ({
          ...prev,
          clientLoader:
            !isClientPackLoader(target.loaderId) &&
            isClientPackLoader(prev.clientLoader)
              ? prev.clientLoader
              : "",
          clientLoaderVersion: prev.clientLoaderVersion.trim(),
          clientPackName: prev.clientPackName?.trim()
            ? prev.clientPackName.trim()
            : null,
          clientPackSummary: prev.clientPackSummary?.trim()
            ? prev.clientPackSummary.trim()
            : null,
        }));
        loadCatalog();
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  }

  const noun = modNoun(target.loaderKind);
  const updates = catalog?.updates ?? [];

  return (
    <div className="space-y-5">
      <ModsSaveBar
        isActive={isActive}
        dirty={dirty}
        pending={pending}
        error={error}
        selector={selector}
        containerAvailable={containerAvailable}
        runningModsEnv={runningModsEnv}
        savedModsEnv={loadout.modsEnv}
        onSave={handleSave}
      />

      <Tabs defaultValue="server">
        <TabsList>
          <TabsTrigger value="server">
            <Boxes className="size-3.5" aria-hidden /> Server {noun.many}
          </TabsTrigger>
          <TabsTrigger value="client">
            <Package className="size-3.5" aria-hidden /> Client pack
          </TabsTrigger>
        </TabsList>

        <TabsContent value="server" className="mt-5 space-y-5">
          {!loaderSupports(loaderForTarget(target), "catalogMods") ? (
            <NoCatalogCard loaderLabel={target.loaderLabel} />
          ) : (
            <>
              {updates.length > 0 || isActive ? (
                <ModUpdatesPanel
                  updates={updates}
                  stagedEnv={modsEnv}
                  noun={noun}
                  onUpdate={stageVersion}
                  onUpdateAll={(batch) =>
                    setModsEnv((prev) =>
                      batch.reduce(
                        (env, u) =>
                          setEntryVersion(env, u.provider, u.slug, u.toVersionId),
                        prev,
                      ),
                    )
                  }
                />
              ) : null}

              <Card>
                <CardHeader>
                  <CardTitle className="inline-flex items-center gap-2">
                    <Boxes className="size-4 text-text-faint" aria-hidden />
                    Server {noun.many} · {target.loaderLabel} {target.mcVersion}
                  </CardTitle>
                  <CardDescription>
                    Search the catalog and stage pinned versions. Required
                    dependencies are reconciled and pinned for you; compatibility
                    is checked as you go.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <ServerModSelector
                    caller={caller}
                    target={target}
                    value={modsEnv}
                    onChange={setModsEnv}
                    initialStaged={catalogToStaged(catalog)}
                    onResolved={setSelector}
                  />
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="inline-flex items-center gap-2">
                    <FileCog className="size-4 text-text-faint" aria-hidden />
                    Mod config
                  </CardTitle>
                  <CardDescription>
                    Override individual settings for the {noun.many} you&apos;ve
                    staged. Beacon merges your keys into each {noun.one}&apos;s own
                    config on apply.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <ModConfigSection
                    modsEnv={modsEnv}
                    value={modConfig}
                    onChange={setModConfig}
                  />
                </CardContent>
              </Card>
            </>
          )}
        </TabsContent>

        <TabsContent value="client" className="mt-5">
          <Card>
            <CardHeader>
              <CardTitle className="inline-flex items-center gap-2">
                <Package className="size-4 text-text-faint" aria-hidden />
                Client pack · what players install
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ClientModsSection
                loadoutId={loadout.id}
                shareBaseUrl={shareBaseUrl}
                value={clientPack}
                onChange={patchClientPack}
                loader={loaderForTarget(target)}
                mcVersion={target.mcVersion}
              />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

// Shown in place of the catalog on a server that can't load Modrinth or
// CurseForge jars (Pumpkin runs its own WebAssembly plugins).
function NoCatalogCard({ loaderLabel }: { loaderLabel: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="inline-flex items-center gap-2">
          <Boxes className="size-4 text-text-faint" aria-hidden />
          Server plugins · {loaderLabel}
        </CardTitle>
        <CardDescription>
          {loaderLabel} doesn&apos;t load Java plugins or mods, so the catalog
          is off. It runs its own WebAssembly plugins: put <code>.wasm</code>{" "}
          files in the server&apos;s <code>plugins/</code> folder and restart.
        </CardDescription>
      </CardHeader>
    </Card>
  );
}

function ModsSaveBar({
  isActive,
  dirty,
  pending,
  error,
  selector,
  containerAvailable,
  runningModsEnv,
  savedModsEnv,
  onSave,
}: {
  isActive: boolean;
  dirty: boolean;
  pending: boolean;
  error: string | null;
  selector: ServerModSelectorState | null;
  containerAvailable: boolean;
  runningModsEnv: string;
  savedModsEnv: string;
  onSave: () => void;
}) {
  const appliesToRunning = isActive && containerAvailable;
  // The active loadout's saved mods vs what the container is running: a non-empty
  // diff means an Apply would change the live server.
  const hasDrift = appliesToRunning && savedModsEnv.trim() !== runningModsEnv.trim();
  return (
    <div className="sticky top-16 z-20 -mx-1 rounded-block border border-border-strong bg-card/90 px-3 py-2 shadow-(--shadow-block-md) backdrop-blur">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div
            className={cn(
              "inline-flex items-center gap-2 font-pixel text-2xs uppercase tracking-[0.16em]",
              dirty ? "text-warning" : "text-text-faint",
            )}
          >
            <StatusDot
              tone={dirty ? "warning" : "online"}
              pulse={dirty}
              size="sm"
            />
            {dirty ? "Unsaved changes" : "Saved"}
          </div>
          <div className="mt-1">
            <SelectorStatus selector={selector} />
          </div>
          {error ? (
            <p className="mt-1 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant={appliesToRunning ? "outline" : "primary"}
            size="sm"
            disabled={!dirty || pending}
            onClick={onSave}
          >
            {pending ? (
              <Loader2 className="size-4 animate-(--animate-block-spin)" />
            ) : (
              <Save className="size-4" />
            )}
            Save{appliesToRunning ? "" : " to loadout"}
          </Button>
          {appliesToRunning ? (
            <ModsApplyBar
              dirty={dirty}
              hasDrift={hasDrift}
              runningModsEnv={runningModsEnv}
              savedModsEnv={savedModsEnv}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function SelectorStatus({
  selector,
}: {
  selector: ServerModSelectorState | null;
}) {
  const view = selector?.view;
  if (!view || view.total === 0) {
    return (
      <span className="text-2xs text-text-faint">
        No server mods staged for this loadout.
      </span>
    );
  }
  if (selector?.status === "loading" && view.status === "unknown") {
    return (
      <span className="inline-flex items-center gap-1.5 text-2xs text-text-faint">
        <Loader2 className="size-3 animate-(--animate-block-spin)" aria-hidden />
        Checking {view.total} mod{view.total === 1 ? "" : "s"}…
      </span>
    );
  }
  if (view.status === "clean") {
    return (
      <span className="inline-flex items-center gap-1.5 text-2xs text-success">
        <CheckCircle2 className="size-3.5" aria-hidden />
        {view.total} mod{view.total === 1 ? "" : "s"} · all compatible
      </span>
    );
  }
  const Icon = view.status === "errors" ? ShieldAlert : AlertTriangle;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-2xs",
        view.status === "errors" ? "text-destructive" : "text-warning",
      )}
    >
      <Icon className="size-3.5" aria-hidden />
      {view.issueCount} {view.issueCount === 1 ? "issue" : "issues"} to review
    </span>
  );
}

// ---- helpers ----

function deriveTarget(
  loadout: LoadoutSummary,
  liveTarget: { mcVersion: string; loaderId: string },
): ModsTarget {
  const loader =
    (loadout.env.TYPE ? getLoaderByType(loadout.env.TYPE) : undefined) ??
    SERVER_LOADERS.find((l) => l.id === liveTarget.loaderId) ??
    SERVER_LOADERS.find((l) => l.id === "paper") ??
    SERVER_LOADERS[0]!;
  const mcVersion = (loadout.env.VERSION ?? "").trim() || liveTarget.mcVersion;
  return {
    mcVersion,
    loaderId: loader.id,
    loaderLabel: loader.label,
    loaderKind: loader.kind,
    installDir: loader.installDir,
    loaders: [...loader.facets],
  };
}

function loaderForTarget(target: ModsTarget): ServerLoader {
  return (
    SERVER_LOADERS.find((l) => l.id === target.loaderId) ??
    SERVER_LOADERS.find((l) => l.id === "paper") ??
    SERVER_LOADERS[0]!
  );
}

function toClientPackState(loadout: LoadoutSummary): ClientPackState {
  return {
    clientMods: loadout.clientMods,
    clientLoader: loadout.clientLoader,
    clientLoaderVersion: loadout.clientLoaderVersion,
    shared: loadout.shared,
    clientPackName: loadout.clientPackName,
    clientPackSummary: loadout.clientPackSummary,
  };
}

function catalogToStaged(catalog: ModsCatalog | null): StagedServerMod[] {
  if (!catalog) return [];
  return catalog.entries.map((e) => ({
    provider: e.entry.provider,
    slug: e.entry.slug,
    title: e.project?.title ?? e.entry.slug,
    iconUrl: e.project?.iconUrl ?? null,
    versionId: e.entry.versionId,
    versionNumber: e.version?.versionNumber ?? null,
    description: e.project?.description ?? "",
  }));
}

// Re-pin one entry in the selection string, preserving order. Goes through
// parse/serialize so provider prefixes survive the round-trip.
function setEntryVersion(
  env: string,
  provider: ModProviderId,
  slug: string,
  versionId: string,
): string {
  const selection = parseServerModsSelection(env);
  const key = serverModKey({ provider, slug });
  let found = false;
  const entries = selection.entries.map((entry) => {
    if (serverModKey(entry) !== key) return entry;
    found = true;
    return { ...entry, versionId };
  });
  if (!found) entries.push({ provider, slug, versionId });
  return serializeServerModsSelection({ entries });
}
