"use client";

import * as React from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  GitBranch,
  Info,
  Link2,
  Loader2,
  Package,
  Plus,
  RefreshCw,
} from "lucide-react";

import {
  CLIENT_PACK_LOADERS,
  clientModEntryFromProvider,
  clientPackLoaderLabel,
  isClientPackLoader,
  playerInstallableProject,
  type ClientModEntry,
} from "@beacon/shared/client-pack";
import {
  DEFAULT_MOD_PROVIDER,
  modProviderLabel,
  type ModProviderId,
} from "@beacon/shared/mod-provider";
import { serializeServerModsSelection } from "@beacon/shared/server-mods-service";
import { getLoaderById, type ServerLoader } from "@beacon/shared/server-loader";

import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";
import { Switch } from "@thoughts-on-things/beacon-ui";
import { Textarea } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

import type {
  ClientModDependency,
  ProjectHit,
  ProjectVersionHit,
  ModsTarget,
} from "../../mods/types";
import {
  ProjectBrowser,
  type ProjectSearchOptions,
} from "@/components/project-browser";
import {
  StagedModList,
  type StagedModListItem,
} from "@/components/mod-staged-list";
import { deriveClientPack } from "@/lib/actions/loadouts";
import { useModProviders } from "@/lib/use-mod-providers";

export type ClientPackState = {
  clientMods: ClientModEntry[];
  // The client loader the pack targets when the server itself isn't a mod
  // loader (Paper/Purpur/Folia/Vanilla). Empty on a mod-loader server, where
  // the pack derives its loader from the server TYPE.
  clientLoader: string;
  clientLoaderVersion: string;
  shared: boolean;
  clientPackName: string | null;
  clientPackSummary: string | null;
};

type SyncNotice = { added: number; skipped: string[] };

export function ClientModsSection({
  loadoutId,
  shareBaseUrl,
  value,
  onChange,
  loader,
  mcVersion,
}: {
  loadoutId: string;
  shareBaseUrl: string;
  value: ClientPackState;
  onChange: (patch: Partial<ClientPackState>) => void;
  loader: ServerLoader;
  mcVersion: string;
}) {
  // A mod-loader server (Fabric/Quilt/Forge/NeoForge) IS its own client
  // loader: the pack derives from the loadout's server mods, no override
  // needed.
  if (isClientPackLoader(loader.id)) {
    return (
      <ClientPackEditor
        loadoutId={loadoutId}
        shareBaseUrl={shareBaseUrl}
        value={value}
        onChange={onChange}
        loader={loader}
        mcVersion={mcVersion}
        serverLabel={loader.label}
        canDeriveFromServer
      />
    );
  }

  // A Paper/Purpur/Folia/Vanilla server accepts vanilla clients. The operator
  // can still recommend optional client-side mods (shaders, a minimap, Sodium)
  // by choosing the client loader those mods target — the launcher installs
  // them while the server keeps accepting vanilla clients.
  const chosen = isClientPackLoader(value.clientLoader)
    ? getLoaderById(value.clientLoader)
    : undefined;

  function chooseLoader(next: string) {
    if (next === value.clientLoader) return;
    // The loader build and staged mods are loader-specific snapshots (a Fabric
    // build/jar won't load on Forge), so any real loader change resets BOTH —
    // not just when mods are already staged. Otherwise an operator who sets a
    // loader version, switches loader, then stages mods would ship a pack that
    // pins the new loader with the old build, and the .mrpack / one-click
    // install fails. Clearing an already-empty mod list is a harmless no-op.
    onChange({ clientLoader: next, clientMods: [], clientLoaderVersion: "" });
  }

  return (
    <div className="space-y-5">
      <ClientLoaderChoice value={chosen?.id ?? ""} onChange={chooseLoader} />
      {chosen ? (
        <ClientPackEditor
          loadoutId={loadoutId}
          shareBaseUrl={shareBaseUrl}
          value={value}
          onChange={onChange}
          loader={chosen}
          mcVersion={mcVersion}
          serverLabel={loader.label}
          canDeriveFromServer={false}
        />
      ) : (
        <EmptyState
          icon={<Package />}
          title="Recommend optional client mods"
          description={`Your ${loader.label} server accepts vanilla clients, so these are extras players opt into — shaders, a minimap, performance mods like Sodium. Pick a client loader above to choose what they install.`}
        />
      )}
    </div>
  );
}

// The client-loader chooser for a server whose own loader can't run mods
// (Paper/Purpur/Folia/Vanilla). Writing it sets the loadout's `clientLoader`
// override so a vanilla-compatible server can still ship a curated client pack.
function ClientLoaderChoice({
  value,
  onChange,
}: {
  value: string;
  onChange: (loader: string) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field
        label="Client loader"
        htmlFor="cp-client-loader"
        hint="The loader players' clients run. Fabric covers most client mods (Sodium, Iris, minimaps)."
      >
        <NativeSelect
          id="cp-client-loader"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">Select a loader…</option>
          {CLIENT_PACK_LOADERS.map((id) => (
            <option key={id} value={id}>
              {clientPackLoaderLabel(id)}
            </option>
          ))}
        </NativeSelect>
      </Field>
    </div>
  );
}

function ClientPackEditor({
  loadoutId,
  shareBaseUrl,
  value,
  onChange,
  loader,
  mcVersion,
  serverLabel,
  canDeriveFromServer,
}: {
  loadoutId: string;
  shareBaseUrl: string;
  value: ClientPackState;
  onChange: (patch: Partial<ClientPackState>) => void;
  // The loader the pack targets — the server loader on a mod-loader server,
  // else the operator's `clientLoader` override on a vanilla-compatible one.
  loader: ServerLoader;
  mcVersion: string;
  // The actual server loader's label, for copy (e.g. "Paper" when `loader` is
  // the Fabric override the pack targets).
  serverLabel: string;
  // Whether "Sync from server mods" applies. Only a mod-loader server's mods
  // are client-installable; a plugin server's mods are server-only plugins,
  // so its client pack is hand-curated instead.
  canDeriveFromServer: boolean;
}) {
  const mods = value.clientMods;
  const [serverSlugs, setServerSlugs] = React.useState<Set<string>>(
    () => new Set(),
  );
  const [syncing, setSyncing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<SyncNotice | null>(null);
  const [reopenSlug, setReopenSlug] = React.useState<string | null>(null);
  // Which catalog the extras browser fronts; the staged pack can mix
  // sources.
  const [provider, setProvider] =
    React.useState<ModProviderId>(DEFAULT_MOD_PROVIDER);
  const providers = useModProviders({ playerInstallable: true });

  const setMods = React.useCallback(
    (next: ClientModEntry[]) => onChange({ clientMods: next }),
    [onChange],
  );

  // Live dependency resolution of the staged client mods. Every required
  // dependency a staged mod pulls in but isn't carrying is OFFERED to add —
  // including loader-required libraries with no client function (e.g.
  // Lithostitched), because the mod loader refuses to launch without the jar
  // present. It's advice: we never auto-add, so a removed dependency stays
  // removed.
  const [clientDeps, setClientDeps] = React.useState<ClientModDependency[]>([]);

  // Re-resolve only when the pinned set changes — not on a reason/required
  // edit. Serialized through the shared selection helpers so non-Modrinth
  // entries keep their provider prefix: a bare token parses as Modrinth on
  // the resolver side, which would resolve a CurseForge mod's required
  // dependencies against the wrong catalog (or not at all).
  const pinnedKey = React.useMemo(
    () =>
      serializeServerModsSelection({
        entries: mods
          .filter((m) => m.versionId)
          .map((m) => ({
            provider: m.provider,
            slug: m.slug.toLowerCase(),
            versionId: m.versionId,
          }))
          .sort((a, b) =>
            `${a.provider}:${a.slug}`.localeCompare(`${b.provider}:${b.slug}`),
          ),
      }),
    [mods],
  );
  const stagedSlugSet = React.useMemo(
    () => new Set(mods.map((m) => m.slug.toLowerCase())),
    [mods],
  );

  React.useEffect(() => {
    // No pinned mods → nothing to resolve. The panel is gated on `pinnedKey`
    // too, so stale results never render; we just don't set state in the effect
    // body (that triggers cascading renders).
    if (!pinnedKey) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetch("/api/admin/client-mods/resolve-deps", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ modsEnv: pinnedKey, loader: loader.id, mcVersion }),
        signal: controller.signal,
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: unknown) => {
          if (!data || controller.signal.aborted) return;
          const d = data as { dependencies?: ClientModDependency[] };
          setClientDeps(Array.isArray(d.dependencies) ? d.dependencies : []);
        })
        .catch(() => {});
    }, 350);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [pinnedKey, loader.id, mcVersion]);

  function addDependency(dep: ClientModDependency) {
    if (stagedSlugSet.has(dep.slug.toLowerCase())) return;
    setMods([...mods, toEntry(dep)]);
  }
  function addAllDependencies() {
    const fresh = clientDeps.filter(
      (d) => !stagedSlugSet.has(d.slug.toLowerCase()),
    );
    if (fresh.length > 0) setMods([...mods, ...fresh.map(toEntry)]);
  }

  async function sync() {
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await deriveClientPack(loadoutId);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      if (!res.data.supported) {
        setError("This loadout's loader has no client equivalent.");
        return;
      }
      const have = new Set(mods.map((m) => m.slug.toLowerCase()));
      const next = [...mods];
      let added = 0;
      const skipped: string[] = [];
      for (const p of res.data.proposed) {
        if (have.has(p.slug.toLowerCase())) continue;
        if (p.unpinned || p.unresolved || !p.downloadUrl) {
          skipped.push(p.slug);
          continue;
        }
        next.push(toEntry(p));
        added += 1;
      }
      setServerSlugs(
        new Set(res.data.proposed.map((p) => p.slug.toLowerCase())),
      );
      setMods(next);
      setNotice({ added, skipped });
    } finally {
      setSyncing(false);
    }
  }

  function stageExtra(project: ProjectHit, version: ProjectVersionHit) {
    const file = version.files.find((f) => f.primary) ?? version.files[0];
    if (!file) {
      setError(`${project.title} version has no downloadable file.`);
      return;
    }
    // The picker only offers player-installable sources; guard anyway.
    const packProject = playerInstallableProject(project);
    if (!packProject) {
      setError(`${project.title} is a server-only custom mod and can't ship to players.`);
      return;
    }
    const entry = clientModEntryFromProvider({
      project: packProject,
      version,
      file,
      required: false,
    });
    setMods([
      ...mods.filter((m) => m.slug.toLowerCase() !== project.slug.toLowerCase()),
      entry,
    ]);
  }

  function updateMod(slug: string, patch: Partial<ClientModEntry>) {
    setMods(
      mods.map((m) =>
        m.slug.toLowerCase() === slug.toLowerCase() ? { ...m, ...patch } : m,
      ),
    );
  }

  function removeMod(slug: string) {
    setMods(mods.filter((m) => m.slug.toLowerCase() !== slug.toLowerCase()));
  }

  // Badge/version lookups are scoped to the ACTIVE provider so a slug
  // staged from one source doesn't read as staged on the other's tab.
  const stagedSet = React.useMemo(
    () =>
      new Set(
        mods
          .filter((m) => m.provider === provider)
          .map((m) => m.slug.toLowerCase()),
      ),
    [mods, provider],
  );
  const resolveStagedVersionId = React.useCallback(
    (slug: string) =>
      mods.find(
        (m) =>
          m.provider === provider &&
          m.slug.toLowerCase() === slug.toLowerCase(),
      )?.versionId ?? null,
    [mods, provider],
  );

  const target: ModsTarget = React.useMemo(
    () => ({
      mcVersion,
      loaderId: loader.id,
      loaderLabel: loader.label,
      loaderKind: loader.kind,
      installDir: loader.installDir,
      loaders: [...loader.facets],
    }),
    [loader, mcVersion],
  );

  const searchProjects = React.useCallback(
    async (
      query: string,
      signal: AbortSignal,
      { unfiltered, sort, categories }: ProjectSearchOptions,
    ): Promise<ProjectHit[]> => {
      const params = new URLSearchParams({ q: query });
      if (provider !== DEFAULT_MOD_PROVIDER) params.set("provider", provider);
      // "Show all" drops the loader/MC and client_side facets so an operator
      // can stage a server-classified library the client search would hide.
      if (unfiltered) {
        params.set("unfiltered", "1");
      } else {
        params.set("loader", loader.id);
        params.set("mcVersion", mcVersion);
      }
      if (sort !== "relevance") params.set("sort", sort);
      if (categories.length > 0) params.set("categories", categories.join(","));
      const res = await fetch(
        `/api/admin/client-mods/search?${params.toString()}`,
        { headers: { accept: "application/json" }, signal },
      );
      if (!res.ok) throw new Error(`search failed: ${res.status}`);
      const data = (await res.json()) as { hits: ProjectHit[] };
      return data.hits;
    },
    [loader.id, mcVersion, provider],
  );

  const fetchProject = React.useCallback(
    async (idOrSlug: string, signal: AbortSignal) => {
      const params = new URLSearchParams({ loader: loader.id });
      if (provider !== DEFAULT_MOD_PROVIDER) params.set("provider", provider);
      const res = await fetch(
        `/api/admin/client-mods/project/${encodeURIComponent(idOrSlug)}?${params.toString()}`,
        { headers: { accept: "application/json" }, signal },
      );
      if (!res.ok) throw new Error(`project fetch failed: ${res.status}`);
      return (await res.json()) as {
        project: ProjectHit & { bodyMarkdown: string | null };
        versions: ProjectVersionHit[];
      };
    },
    [loader.id, provider],
  );

  return (
    <div className="space-y-5">
      {canDeriveFromServer ? (
        <div className="rounded-block border border-border-strong bg-muted/15 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm text-text-secondary">
                Players install these to join. Sync pulls the client-side mods
                from this loadout&apos;s server mods automatically — then add
                client-only extras like shaders or a minimap below.
              </p>
              <p className="mt-1 text-2xs text-text-faint">
                Sync reads your <strong>saved</strong> server mods, so save the
                loadout first if you just changed them.
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void sync()}
              disabled={syncing}
            >
              {syncing ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
              )}
              Sync from server mods
            </Button>
          </div>
          {notice ? (
            <p className="mt-3 text-xs text-success" aria-live="polite">
              {notice.added > 0
                ? `Added ${notice.added} client mod${notice.added === 1 ? "" : "s"} from your server mods.`
                : "No new client mods to add — your pack is already in sync."}
              {notice.skipped.length > 0 ? (
                <span className="text-warning">
                  {" "}
                  Skipped {notice.skipped.join(", ")} (unpinned or unresolved
                  upstream — pin them in the Mods section, or add manually
                  below).
                </span>
              ) : null}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="flex items-start gap-2 rounded-block border border-border-strong bg-muted/15 p-4 text-sm text-text-secondary">
          <Info className="mt-0.5 size-4 shrink-0 text-text-faint" aria-hidden />
          <p>
            These install through the player&apos;s launcher. Mark a mod{" "}
            <strong>Required</strong> to install it for everyone, or{" "}
            <strong>Recommended</strong> to let players opt in — your{" "}
            {serverLabel} server keeps accepting vanilla clients either way.
          </p>
        </div>
      )}
      {error ? (
        <p className="text-xs text-destructive" aria-live="polite">
          {error}
        </p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
        <Field
          label="Loader version"
          htmlFor="cp-loader-version"
          hint={`The ${loader.label} build the pack pins, e.g. 0.16.9.`}
        >
          <Input
            id="cp-loader-version"
            value={value.clientLoaderVersion}
            maxLength={40}
            onChange={(e) => onChange({ clientLoaderVersion: e.target.value })}
            placeholder="0.16.9"
          />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Pack name" htmlFor="cp-name" optional>
          <Input
            id="cp-name"
            value={value.clientPackName ?? ""}
            maxLength={80}
            onChange={(e) =>
              onChange({ clientPackName: e.target.value || null })
            }
            placeholder="Defaults to the loadout name"
          />
        </Field>
        <Field label="Summary" htmlFor="cp-summary" optional>
          <Input
            id="cp-summary"
            value={value.clientPackSummary ?? ""}
            maxLength={300}
            onChange={(e) =>
              onChange({ clientPackSummary: e.target.value || null })
            }
            placeholder="Shown to players in their launcher"
          />
        </Field>
      </div>

      {mods.length > 0 && value.clientLoaderVersion.trim() === "" ? (
        <div className="flex items-start gap-2 rounded-block border border-warning/40 bg-warning/8 p-3 text-xs text-warning">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            Set a loader version above so players get a one-click pack. Without
            it they can only install manually.
          </span>
        </div>
      ) : null}

      <StagedMods
        mods={mods}
        serverSlugs={serverSlugs}
        canDeriveFromServer={canDeriveFromServer}
        onUpdate={updateMod}
        onRemove={removeMod}
        onChangeVersion={(slug) => setReopenSlug(slug)}
      />

      <ClientDependencyPanel
        dependencies={
          pinnedKey
            ? clientDeps.filter(
                (d) => !stagedSlugSet.has(d.slug.toLowerCase()),
              )
            : []
        }
        onAdd={addDependency}
        onAddAll={addAllDependencies}
      />

      <div>
        <div className="mb-2 font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
          {canDeriveFromServer ? "Add a client-only extra" : "Add a client mod"}
        </div>
        <ProjectBrowser
          provider={provider}
          providers={providers}
          onProviderChange={setProvider}
          target={target}
          installedSet={EMPTY_SET}
          stagedSet={stagedSet}
          resolveStagedVersionId={resolveStagedVersionId}
          noun={{ one: "mod", many: "mods" }}
          searchProjects={searchProjects}
          fetchProject={fetchProject}
          onStage={stageExtra}
          openSlugOverride={reopenSlug}
          onOverrideHandled={() => setReopenSlug(null)}
        />
      </div>

      <ShareControl
        loadoutId={loadoutId}
        shareBaseUrl={shareBaseUrl}
        shared={value.shared}
        onChange={(shared) => onChange({ shared })}
      />
    </div>
  );
}

// The client-pack dependency offer. Every required dependency a staged mod
// pulls in but isn't carrying — INCLUDING loader-required libraries with no
// client function (e.g. Lithostitched), which the loader still needs present —
// surfaced with one-click add. Advice, never a gate: we don't auto-add, and we
// don't second-guess WHETHER a mod belongs on the client (Modrinth's side data
// is too unreliable to call that without hardcoding mod lists).
function ClientDependencyPanel({
  dependencies,
  onAdd,
  onAddAll,
}: {
  dependencies: ClientModDependency[];
  onAdd: (dep: ClientModDependency) => void;
  onAddAll: () => void;
}) {
  if (dependencies.length === 0) return null;
  return (
    <div className="animate-fade-in rounded-block border border-warning/45 bg-warning/8 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-2 font-pixel text-2xs uppercase tracking-[0.16em] text-warning">
          <GitBranch className="size-3.5" aria-hidden />
          {dependencies.length === 1 ? "Needs a dependency" : "Needs dependencies"}
        </div>
        {dependencies.length > 1 ? (
          <Button type="button" variant="outline" size="sm" onClick={onAddAll}>
            <Plus className="size-3.5" /> Add all
          </Button>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-text-secondary">
        Required by what you&apos;ve staged — the pack won&apos;t launch without
        them. Some (like worldgen libraries) do nothing on the client but the
        loader still needs the file present.
      </p>
      <ul className="mt-2 space-y-2">
        {dependencies.map((dep) => (
          <li
            key={dep.projectId || dep.slug}
            className="flex items-center justify-between gap-2 text-xs"
          >
            <div className="inline-flex min-w-0 items-center gap-2">
              <span className="truncate font-medium text-foreground">
                {dep.title}
              </span>
              {dep.versionNumber ? (
                <span className="font-mono text-2xs text-text-faint">
                  {dep.versionNumber}
                </span>
              ) : null}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onAdd(dep)}
            >
              <Plus className="size-3.5" /> Add
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function StagedMods({
  mods,
  serverSlugs,
  canDeriveFromServer,
  onUpdate,
  onRemove,
  onChangeVersion,
}: {
  mods: ClientModEntry[];
  serverSlugs: Set<string>;
  canDeriveFromServer: boolean;
  onUpdate: (slug: string, patch: Partial<ClientModEntry>) => void;
  onRemove: (slug: string) => void;
  onChangeVersion: (slug: string) => void;
}) {
  if (mods.length === 0) {
    return (
      <EmptyState
        icon={<Package />}
        title="No client mods yet"
        description={
          canDeriveFromServer
            ? "Sync from your server mods above, or search for a client-only extra below."
            : "Search below to recommend your first client mod."
        }
      />
    );
  }

  const bySlug = new Map(mods.map((m) => [m.slug.toLowerCase(), m]));

  const items: StagedModListItem[] = mods.map((mod) => {
    const fromServer = serverSlugs.has(mod.slug.toLowerCase());
    const unresolved = !mod.downloadUrl || !mod.versionId;
    return {
      slug: mod.slug,
      providerId: mod.provider,
      providerLabel:
        mod.provider === DEFAULT_MOD_PROVIDER
          ? null
          : modProviderLabel(mod.provider),
      title: mod.title,
      iconUrl: mod.iconUrl,
      versionLabel: mod.versionNumber ?? null,
      pinned: Boolean(mod.versionId),
      badges: (
        <>
          {fromServer ? (
            <Badge tone="muted" size="sm">
              From server mods
            </Badge>
          ) : null}
          {unresolved ? (
            <Badge tone="warning" size="sm">
              <AlertTriangle className="mr-1 size-3" /> Needs a version
            </Badge>
          ) : null}
        </>
      ),
    };
  });

  return (
    <StagedModList
      items={items}
      changeLabel="Change version"
      onOpen={onChangeVersion}
      onRemove={onRemove}
      renderControls={(item) => {
        const mod = bySlug.get(item.slug.toLowerCase());
        if (!mod) return null;
        return (
          <div className="space-y-2">
            <div className="inline-flex overflow-hidden rounded-block border border-border-strong">
              <button
                type="button"
                onClick={() => onUpdate(mod.slug, { required: true })}
                className={cn(
                  "px-2.5 py-1 font-pixel text-2xs uppercase tracking-wide",
                  mod.required
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-text-faint",
                )}
              >
                Required
              </button>
              <button
                type="button"
                onClick={() => onUpdate(mod.slug, { required: false })}
                className={cn(
                  "px-2.5 py-1 font-pixel text-2xs uppercase tracking-wide",
                  !mod.required
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-text-faint",
                )}
              >
                Recommended
              </button>
            </div>
            <Textarea
              value={mod.reason}
              maxLength={500}
              rows={2}
              onChange={(e) => onUpdate(mod.slug, { reason: e.target.value })}
              placeholder="Why is this mod here? Shown to players (optional)."
            />
          </div>
        );
      }}
    />
  );
}

function ShareControl({
  loadoutId,
  shareBaseUrl,
  shared,
  onChange,
}: {
  loadoutId: string;
  shareBaseUrl: string;
  shared: boolean;
  onChange: (shared: boolean) => void;
}) {
  const [copied, setCopied] = React.useState(false);
  const path = `/i/${loadoutId}`;
  // Server-resolved base when configured; otherwise show a relative path
  // and resolve the absolute URL from the browser at copy time.
  const display = shareBaseUrl ? `${shareBaseUrl}${path}` : path;

  async function copy() {
    const absolute = shareBaseUrl
      ? `${shareBaseUrl}${path}`
      : `${window.location.origin}${path}`;
    try {
      await navigator.clipboard.writeText(absolute);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be unavailable (insecure context); ignore.
    }
  }

  return (
    <div className="rounded-block border border-border-strong bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-2">
          <Link2 className="size-4 text-text-faint" aria-hidden />
          <div>
            <div className="font-display text-sm text-foreground">
              Public install link
            </div>
            <p className="text-2xs text-text-faint">
              Lets anyone with the link see this pack and download it — drop it
              in Discord. Off keeps it members-only.
            </p>
          </div>
        </div>
        <Switch checked={shared} onCheckedChange={onChange} aria-label="Share publicly" />
      </div>
      {shared ? (
        <div className="mt-3 flex items-center gap-2">
          <Input readOnly value={display} className="font-mono text-xs" />
          <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
            {copied ? (
              <Check className="size-4" />
            ) : (
              <Copy className="size-4" />
            )}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

// Drops the proposal-only metadata, leaving a clean stored entry.
function toEntry(p: ClientModEntry & Record<string, unknown>): ClientModEntry {
  return {
    provider: p.provider,
    projectId: p.projectId,
    slug: p.slug,
    title: p.title,
    iconUrl: p.iconUrl,
    versionId: p.versionId,
    versionNumber: p.versionNumber,
    fileName: p.fileName,
    downloadUrl: p.downloadUrl,
    sha1: p.sha1,
    sha512: p.sha512,
    fileSizeBytes: p.fileSizeBytes,
    required: p.required,
    reason: p.reason,
  };
}

const EMPTY_SET = new Set<string>();
