"use client";

import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  GitBranch,
  Globe,
  Heart,
  ImageIcon,
  PackageCheck,
  Pin,
  Scale,
  Search,
  ShieldAlert,
  Sparkles,
  Tag,
  X,
} from "lucide-react";

import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import { EmptyState } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@thoughts-on-things/beacon-ui";
import { Skeleton } from "@thoughts-on-things/beacon-ui";
import { Switch } from "@thoughts-on-things/beacon-ui";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

import {
  DEFAULT_MOD_PROVIDER,
  getModProviderInfo,
  providerProjectUrl,
  type ModProviderId,
} from "@beacon/shared/mod-provider";

import { ModIcon } from "@/app/(admin)/admin/server/mods/mod-icon";
import type {
  ProjectHit,
  ProjectVersionHit,
  ModsTarget,
} from "@/app/(admin)/admin/server/mods/types";
import { Markdown } from "@/components/markdown";

const DEBOUNCE_MS = 250;
const VERSION_BATCH_SIZE = 48;

export type ProjectSearchSort =
  | "relevance"
  | "downloads"
  | "follows"
  | "newest"
  | "updated";

// Options the browser hands its consumer's `searchProjects` on every run.
// `unfiltered` drops the loader/MC filter; `sort` is the normalized sort
// key (each provider maps it to its API's parameter); `categories` are
// extra content facets from the chip row.
export type ProjectSearchOptions = {
  unfiltered: boolean;
  sort: ProjectSearchSort;
  categories: string[];
};

const SORT_OPTIONS: { value: ProjectSearchSort; label: string }[] = [
  { value: "relevance", label: "Relevance" },
  { value: "downloads", label: "Most downloads" },
  { value: "follows", label: "Most followers" },
  { value: "updated", label: "Recently updated" },
  { value: "newest", label: "Newest" },
];

// One provider the picker can offer, with its runtime availability (the
// `mods.providers` verb's row shape). An unavailable provider renders
// disabled with `hint` as the tooltip so the operator learns how to
// enable it instead of wondering where CurseForge went.
export type ProviderOption = {
  id: ModProviderId;
  label: string;
  available: boolean;
  hint: string | null;
};

// Shared project browser: a Search + filter bar + result grid that opens
// a per-row tabbed project sheet (Overview / Versions / Gallery) with a
// per-version Stage button. Consumers wire in `onStage` to decide what
// happens to the selection (live `mods.apply` on the server mods page; a
// loadout-local state setter inside the loadout editor).
//
// `provider` picks which registered source the browser fronts — it
// drives the category chip taxonomy, the sort menu, and the copy; the
// consumer's `searchProjects`/`fetchProject` are expected to query the
// same provider (they close over it when building route URLs). When the
// caller supplies more than one `providers` option it must also own the
// provider state: the browser renders the source pills and reports picks
// through `onProviderChange`.
//
// `target` controls which loader/MC filter the search runs against, so
// the loadout editor can browse Fabric mods even while the live
// container runs Paper.
//
// `installedSet` / `stagedSet` colour result cards with status badges.
// `currentStagedVersionId` for the open project highlights the
// currently-staged version row inside the sheet.
//
// `searchProjects` + `fetchProject` are injected so the caller chooses
// whether to use the live admin-rpc routes or another transport.
export type ProjectBrowserProps = {
  provider?: ModProviderId;
  // The sources the picker offers. Omitted/single-entry ⇒ no picker row.
  providers?: readonly ProviderOption[];
  onProviderChange?: (id: ModProviderId) => void;
  target: ModsTarget;
  installedSet: Set<string>;
  stagedSet: Set<string>;
  resolveStagedVersionId: (slug: string) => string | null;
  // What appears in the "Search…" placeholder and empty-state strings.
  noun: { one: string; many: string };
  searchProjects: (
    query: string,
    signal: AbortSignal,
    options: ProjectSearchOptions,
  ) => Promise<ProjectHit[]>;
  fetchProject: (
    idOrSlug: string,
    signal: AbortSignal,
    options: { unfiltered: boolean },
  ) => Promise<{
    project: ProjectHit & { bodyMarkdown: string | null };
    versions: ProjectVersionHit[];
  }>;
  onStage: (project: ProjectHit, version: ProjectVersionHit) => void;
  // Optional: tell the browser to open the project sheet for this slug.
  // Lets a parent's "Change version" affordance (e.g., a staged-mods
  // panel) re-open the sheet for an already-staged mod. The browser
  // calls `onOverrideHandled` once it has picked up the value so the
  // parent can clear its trigger state.
  openSlugOverride?: string | null;
  onOverrideHandled?: () => void;
  // Provider-specific controls rendered under the source pills (the custom
  // library's "Add custom mod" manager), and a counter the caller bumps to
  // re-run the current search after that catalog changes.
  sourceControls?: React.ReactNode;
  refreshKey?: number;
};

export function ProjectBrowser({
  provider = DEFAULT_MOD_PROVIDER,
  providers,
  onProviderChange,
  target,
  installedSet,
  stagedSet,
  resolveStagedVersionId,
  noun,
  searchProjects,
  fetchProject,
  onStage,
  openSlugOverride,
  onOverrideHandled,
  sourceControls,
  refreshKey = 0,
}: ProjectBrowserProps) {
  const providerInfo = getModProviderInfo(provider);
  // A local catalog lists in full before anything is typed.
  const browseAll = providerInfo.listsWithoutQuery;
  const [query, setQuery] = React.useState("");
  const [debounced, setDebounced] = React.useState("");
  const [searchResult, setSearchResult] = React.useState<{
    query: string;
    status: "loading" | "ok" | "error";
    hits: ProjectHit[];
    errorMessage: string | null;
  } | null>(null);
  // What the sheet is open on: `ref` is the identifier handed to
  // `fetchProject` — the slug on Modrinth, but the PROJECT ID elsewhere
  // (a CurseForge slug is only unique within a class, so a plugin hit
  // could otherwise resolve to a same-named mod). `slug` keys the
  // staged-version highlight, which consumers track by slug. A parent's
  // `openSlugOverride` stays slug-based (staged rows only know slugs).
  const [internalOpen, setInternalOpen] = React.useState<{
    ref: string;
    slug: string;
  } | null>(null);
  const openRef = openSlugOverride ?? internalOpen?.ref ?? null;
  const openSlug = openSlugOverride ?? internalOpen?.slug ?? null;
  // Default to filtering by the loadout/server target. Operators can opt
  // out per-session to browse the provider's full catalog.
  const [unfiltered, setUnfiltered] = React.useState(false);
  const [sort, setSort] = React.useState<ProjectSearchSort>("relevance");
  const [categories, setCategories] = React.useState<string[]>([]);

  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  // A provider switch changes the whole taxonomy: category slugs don't
  // carry over, the sort menu may shrink, and results from the previous
  // source must not linger while the new search is in flight. The query
  // is deliberately KEPT so the same search re-runs against the new
  // source — that's the point of switching. Adjusted during render (the
  // React "derive state from a prop change" pattern) so no stale frame
  // ever paints.
  const [prevProvider, setPrevProvider] = React.useState(provider);
  if (prevProvider !== provider) {
    setPrevProvider(provider);
    setCategories([]);
    setSearchResult(null);
    setInternalOpen(null);
    if (!getModProviderInfo(provider).sorts.includes(sort)) {
      setSort("relevance");
    }
  }

  React.useEffect(() => {
    if (debounced.length === 0 && !browseAll) return;
    const controller = new AbortController();
    void searchProjects(debounced, controller.signal, {
      unfiltered,
      sort,
      categories,
    })
      .then((hits) => {
        if (controller.signal.aborted) return;
        setSearchResult({
          query: debounced,
          status: "ok",
          hits,
          errorMessage: null,
        });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setSearchResult({
          query: debounced,
          status: "error",
          hits: [],
          errorMessage: err instanceof Error ? err.message : String(err),
        });
      });
    return () => controller.abort();
  }, [
    debounced,
    searchProjects,
    unfiltered,
    sort,
    categories,
    provider,
    browseAll,
    refreshKey,
  ]);

  const display = ((): {
    state: "idle" | "loading" | "ok" | "error";
    hits: ProjectHit[];
    errorMessage: string | null;
  } => {
    if (debounced.length === 0 && !browseAll) {
      return { state: "idle", hits: [], errorMessage: null };
    }
    if (!searchResult || searchResult.query !== debounced) {
      return { state: "loading", hits: [], errorMessage: null };
    }
    return {
      state: searchResult.status,
      hits: searchResult.hits,
      errorMessage: searchResult.errorMessage,
    };
  })();

  const toggleCategory = React.useCallback((value: string) => {
    setCategories((prev) =>
      prev.includes(value)
        ? prev.filter((c) => c !== value)
        : [...prev, value],
    );
  }, []);

  return (
    <>
      <section className="min-w-0 rounded-block border border-border-strong bg-muted/15 p-4 shadow-(--shadow-block-sm)">
        <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <div className="font-pixel text-sm uppercase tracking-[0.16em] text-foreground">
              Search catalog
            </div>
            <p className="mt-1 text-sm text-text-secondary">
              {unfiltered ? (
                <>Filters off. Showing every {providerInfo.label} result.</>
              ) : (
                <>
                  Filtered to {target.loaderLabel} {target.mcVersion}.
                </>
              )}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <label
              htmlFor="project-browser-unfiltered"
              className="inline-flex cursor-pointer items-center gap-2 text-2xs uppercase tracking-[0.16em] text-text-faint"
            >
              <Switch
                id="project-browser-unfiltered"
                checked={unfiltered}
                onCheckedChange={setUnfiltered}
              />
              Show all
            </label>
            {display.state === "ok" ? (
              <Badge tone="muted" size="sm">
                {display.hits.length} shown
              </Badge>
            ) : null}
          </div>
        </div>

        {providers && providers.length > 1 ? (
          <div
            className="mb-3 flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label="Mod source"
          >
            <span className="inline-flex items-center gap-1 text-2xs uppercase tracking-[0.16em] text-text-faint">
              <Globe className="size-3" /> Source
            </span>
            {providers.map((p) => {
              const active = p.id === provider;
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={active}
                  disabled={!p.available}
                  title={p.available ? undefined : p.hint ?? undefined}
                  onClick={() => {
                    if (p.id !== provider) onProviderChange?.(p.id);
                  }}
                  className={cn(
                    "rounded-block border px-2.5 py-1 font-pixel text-2xs uppercase tracking-[0.14em] transition-colors duration-(--duration-fast)",
                    active
                      ? "border-primary/55 bg-primary/15 text-accent-foreground"
                      : p.available
                        ? "border-border bg-muted/30 text-text-faint hover:border-border-strong hover:text-text-secondary"
                        : "cursor-not-allowed border-border bg-muted/20 text-text-fainter",
                  )}
                >
                  {p.label}
                </button>
              );
            })}
            {providers.some((p) => !p.available) ? (
              <span className="ml-1 text-2xs text-text-faint">
                {providers.find((p) => !p.available)?.hint}
              </span>
            ) : null}
          </div>
        ) : null}

        {sourceControls}

        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-faint"
            />
            <Input
              type="search"
              value={query}
              placeholder={
                browseAll
                  ? `Filter your ${providerInfo.label.toLowerCase()} ${noun.many}`
                  : `Search ${noun.many} on ${providerInfo.label}, try luckperms or worldedit`
              }
              aria-label={`Search ${providerInfo.label} ${noun.many}`}
              onChange={(e) => setQuery(e.target.value)}
              className="pl-9 pr-9"
            />
            {query.length > 0 ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery("")}
                className="absolute right-2 top-1/2 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-block text-text-faint hover:bg-secondary/40 hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>
          <NativeSelect
            aria-label="Sort results"
            value={sort}
            onChange={(e) => setSort(e.target.value as ProjectSearchSort)}
            className="sm:w-48"
          >
            {SORT_OPTIONS.filter((o) =>
              providerInfo.sorts.includes(o.value),
            ).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </NativeSelect>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-2xs uppercase tracking-[0.16em] text-text-faint">
            <Tag className="size-3" /> Categories
          </span>
          {providerInfo.categories.map((c) => {
            const active = categories.includes(c.slug);
            return (
              <button
                key={c.slug}
                type="button"
                aria-pressed={active}
                onClick={() => toggleCategory(c.slug)}
                className={cn(
                  "rounded-block border px-2 py-0.5 text-2xs font-medium transition-colors duration-(--duration-fast)",
                  active
                    ? "border-primary/55 bg-primary/15 text-accent-foreground"
                    : "border-border bg-muted/30 text-text-faint hover:border-border-strong hover:text-text-secondary",
                )}
              >
                {c.label}
              </button>
            );
          })}
          {categories.length > 0 ? (
            <button
              type="button"
              onClick={() => setCategories([])}
              className="ml-1 inline-flex items-center gap-1 text-2xs text-text-faint hover:text-foreground"
            >
              <X className="size-3" /> Clear
            </button>
          ) : null}
        </div>

        <div className="mt-4">
          {display.state === "idle" && (
            <EmptyState
              icon={<Sparkles />}
              title={`Search ${providerInfo.label} for ${noun.many}`}
              description="Start typing to browse. Open a result to review versions and stage a pinned release."
            />
          )}

          {display.state === "loading" && <ResultsSkeleton />}

          {display.state === "error" && (
            <EmptyState
              icon={<ShieldAlert />}
              title="Search failed"
              description={
                display.errorMessage ??
                `${providerInfo.label} might be unreachable: try again in a moment.`
              }
            />
          )}

          {display.state === "ok" &&
            display.hits.length === 0 &&
            debounced.length === 0 && (
              <EmptyState
                icon={<Sparkles />}
                title={`No ${providerInfo.label.toLowerCase()} ${noun.many} yet`}
                description="Add one from a download URL or a GitHub release, then stage a version here."
              />
            )}

          {display.state === "ok" && display.hits.length === 0 && debounced.length > 0 && (
            <EmptyState
              icon={<Search />}
              title={`No ${noun.many} matched "${debounced}"`}
              description={`Try a different keyword or clear a category filter. ${providerInfo.label} indexes by slug, title, and description.`}
            />
          )}

          {display.state === "ok" && display.hits.length > 0 && (
            <ul className="grid gap-3 lg:grid-cols-2">
              {display.hits.map((hit) => (
                <SearchRow
                  key={hit.projectId}
                  hit={hit}
                  installed={installedSet.has(hit.slug.toLowerCase())}
                  staged={stagedSet.has(hit.slug.toLowerCase())}
                  onOpen={() =>
                    setInternalOpen({
                      ref:
                        hit.provider === DEFAULT_MOD_PROVIDER
                          ? hit.slug
                          : hit.projectId,
                      slug: hit.slug,
                    })
                  }
                />
              ))}
            </ul>
          )}
        </div>
      </section>

      <ProjectSheet
        slug={openRef}
        providerLabel={providerInfo.label}
        target={target}
        installedSet={installedSet}
        stagedSet={stagedSet}
        currentStagedVersionId={
          openSlug ? resolveStagedVersionId(openSlug) : null
        }
        fetchProject={fetchProject}
        unfiltered={unfiltered}
        onStage={(project, version) => {
          onStage(project, version);
          setInternalOpen(null);
          onOverrideHandled?.();
        }}
        onOpenChange={(open) => {
          if (!open) {
            setInternalOpen(null);
            onOverrideHandled?.();
          }
        }}
      />
    </>
  );
}

function SearchRow({
  hit,
  installed,
  staged,
  onOpen,
}: {
  hit: ProjectHit;
  installed: boolean;
  staged: boolean;
  onOpen: () => void;
}) {
  const chips = hit.categories.filter((c) => !hit.loaders.includes(c)).slice(0, 2);
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          "group flex h-full w-full items-start gap-3 rounded-block border border-border-strong bg-card/60 p-3 text-left",
          "shadow-(--shadow-block-sm) transition-[transform,background-color,box-shadow] duration-(--duration-fast)",
          "hover:-translate-y-px hover:bg-muted/30 hover:shadow-(--shadow-block-md)",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        )}
      >
        <ModIcon iconUrl={hit.iconUrl} alt={hit.title} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="font-display text-foreground">
              {hit.title}
            </span>
            <span className="font-mono text-2xs text-text-faint">{hit.slug}</span>
            {installed ? (
              <Badge tone="success" size="sm">
                <CheckCircle2 className="mr-1 size-3" /> Installed
              </Badge>
            ) : null}
            {staged && !installed ? (
              <Badge tone="primary" size="sm">
                <PackageCheck className="mr-1 size-3" /> Staged
              </Badge>
            ) : null}
          </div>
          <p className="mt-0.5 line-clamp-2 text-sm text-text-secondary">
            {hit.description}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-2xs">
            <span className="inline-flex items-center gap-1 text-text-faint">
              <Download className="size-3" />
              {compactNumber(hit.downloads)}
            </span>
            <span className="text-text-faint">·</span>
            <span className="text-text-faint">
              {hit.loaders.slice(0, 3).join(", ") || "loader unknown"}
            </span>
            {chips.map((c) => (
              <Badge key={c} tone="muted" size="sm">
                {prettyCategory(c)}
              </Badge>
            ))}
            {hit.serverSide === "unsupported" ? (
              <Badge tone="danger" size="sm">
                <AlertTriangle className="mr-1 size-3" /> Client-only
              </Badge>
            ) : null}
          </div>
        </div>
      </button>
    </li>
  );
}

function ProjectSheet({
  slug,
  providerLabel,
  target,
  installedSet,
  stagedSet,
  currentStagedVersionId,
  fetchProject,
  unfiltered,
  onStage,
  onOpenChange,
}: {
  slug: string | null;
  providerLabel: string;
  target: ModsTarget;
  installedSet: Set<string>;
  stagedSet: Set<string>;
  currentStagedVersionId: string | null;
  fetchProject: ProjectBrowserProps["fetchProject"];
  unfiltered: boolean;
  onStage: (project: ProjectHit, version: ProjectVersionHit) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const open = slug !== null;
  const [projectResult, setProjectResult] = React.useState<
    | {
        slug: string;
        status: "ok" | "error";
        data: {
          project: ProjectHit & { bodyMarkdown: string | null };
          versions: ProjectVersionHit[];
        } | null;
      }
    | null
  >(null);

  React.useEffect(() => {
    if (!slug) return;
    const controller = new AbortController();
    void fetchProject(slug, controller.signal, { unfiltered })
      .then((result) => {
        if (controller.signal.aborted) return;
        setProjectResult({ slug, status: "ok", data: result });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setProjectResult({ slug, status: "error", data: null });
      });
    return () => controller.abort();
  }, [slug, fetchProject, unfiltered]);

  const { state, data } = ((): {
    state: "idle" | "loading" | "ok" | "error";
    data:
      | {
          project: ProjectHit & { bodyMarkdown: string | null };
          versions: ProjectVersionHit[];
        }
      | null;
  } => {
    if (!slug) return { state: "idle", data: null };
    if (!projectResult || projectResult.slug !== slug) {
      return { state: "loading", data: null };
    }
    return { state: projectResult.status, data: projectResult.data };
  })();

  const installed = slug ? installedSet.has(slug.toLowerCase()) : false;
  const staged = slug ? stagedSet.has(slug.toLowerCase()) : false;
  const targetLoaders = React.useMemo<Set<string>>(
    () => new Set(target.loaders.map((l: string) => l.toLowerCase())),
    [target.loaders],
  );
  const project = data?.project ?? null;
  const gallery = project?.gallery ?? [];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-2xl">
        <SheetHeader>
          <div className="flex items-center gap-2">
            <ModIcon
              iconUrl={project?.iconUrl ?? null}
              alt={project?.title ?? slug ?? "Project"}
              size="sm"
            />
            <SheetTitle>{project?.title ?? slug ?? "Project"}</SheetTitle>
            {installed ? (
              <Badge tone="success" size="sm">
                Installed
              </Badge>
            ) : null}
            {staged && !installed ? (
              <Badge tone="primary" size="sm">
                Staged
              </Badge>
            ) : null}
          </div>
          <SheetDescription>
            {project?.description ?? "Loading…"}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 px-5 pb-5">
          {state === "loading" && (
            <div className="space-y-3 pt-2">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-24 w-full" />
            </div>
          )}

          {state === "error" && (
            <EmptyState
              icon={<ShieldAlert />}
              title="Couldn't load this project"
              description={`${providerLabel} might be unreachable. Close and try again in a moment.`}
            />
          )}

          {state === "ok" && data && project ? (
            <>
              <ProjectMeta project={project} />

              <Tabs defaultValue="overview" className="mt-5">
                <TabsList className="w-full">
                  <TabsTrigger value="overview" className="flex-1">
                    Overview
                  </TabsTrigger>
                  <TabsTrigger value="versions" className="flex-1">
                    Versions
                  </TabsTrigger>
                  {gallery.length > 0 ? (
                    <TabsTrigger value="gallery" className="flex-1">
                      <ImageIcon className="size-3.5" /> Gallery
                    </TabsTrigger>
                  ) : null}
                </TabsList>

                <TabsContent value="overview" className="mt-4">
                  <OverviewTab project={project} />
                </TabsContent>

                <TabsContent value="versions" className="mt-4">
                  <VersionsTab
                    slug={slug ?? ""}
                    providerLabel={providerLabel}
                    versions={data.versions}
                    target={target}
                    targetLoaders={targetLoaders}
                    unfiltered={unfiltered}
                    currentStagedVersionId={currentStagedVersionId}
                    onStage={(version) => onStage(project, version)}
                  />
                </TabsContent>

                {gallery.length > 0 ? (
                  <TabsContent value="gallery" className="mt-4">
                    <GalleryTab images={gallery} />
                  </TabsContent>
                ) : null}
              </Tabs>
            </>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function ProjectMeta({
  project,
}: {
  project: ProjectHit & { bodyMarkdown: string | null };
}) {
  const updated = formatUpdated(project.updatedAt);
  const chips = project.categories
    .filter((c) => !project.loaders.includes(c))
    .slice(0, 6);
  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-2xs text-text-faint">
        {project.author ? (
          <span>
            by <span className="text-text-secondary">{project.author}</span>
          </span>
        ) : null}
        <span className="inline-flex items-center gap-1">
          <Download className="size-3" /> {compactNumber(project.downloads)}
        </span>
        <span className="inline-flex items-center gap-1">
          <Heart className="size-3" /> {compactNumber(project.followers)}
        </span>
        {updated ? (
          <span className="inline-flex items-center gap-1">
            <Clock className="size-3" /> updated {updated}
          </span>
        ) : null}
        <a
          href={providerProjectUrl(project)}
          target="_blank"
          rel="noreferrer"
          className="ml-auto inline-flex items-center gap-1 text-text-muted hover:text-foreground"
        >
          <ExternalLink className="size-3" /> Open on{" "}
          {getModProviderInfo(project.provider).label}
        </a>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone="muted" size="sm">
          {formatSide(project.serverSide)}
        </Badge>
        <Badge tone="muted" size="sm">
          {project.projectType}
        </Badge>
        {project.license ? (
          <Badge tone="muted" size="sm">
            <Scale className="mr-1 size-3" /> {project.license.name}
          </Badge>
        ) : null}
        {chips.map((c) => (
          <Badge key={c} tone="muted" size="sm">
            {prettyCategory(c)}
          </Badge>
        ))}
      </div>
    </div>
  );
}

function OverviewTab({
  project,
}: {
  project: ProjectHit & { bodyMarkdown: string | null };
}) {
  if (project.bodyMarkdown && project.bodyMarkdown.trim().length > 0) {
    return (
      <div className="rounded-block border border-border bg-card/40 p-4">
        <Markdown>{project.bodyMarkdown}</Markdown>
      </div>
    );
  }
  // Some providers (CurseForge) publish full descriptions only as HTML on
  // their own site; show the summary and hand off for the long read.
  const info = getModProviderInfo(project.provider);
  return (
    <div className="space-y-3 rounded-block border border-border bg-card/40 p-4">
      <p className="text-sm leading-relaxed text-text-secondary">
        {project.description || "No description provided."}
      </p>
      <a
        href={providerProjectUrl(project)}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 text-2xs uppercase tracking-[0.14em] text-text-faint hover:text-foreground"
      >
        <ExternalLink className="size-3" /> Read the full description on{" "}
        {info.label}
      </a>
    </div>
  );
}

function VersionsTab({
  slug,
  providerLabel,
  versions,
  target,
  targetLoaders,
  unfiltered,
  currentStagedVersionId,
  onStage,
}: {
  slug: string;
  providerLabel: string;
  versions: ProjectVersionHit[];
  target: ModsTarget;
  targetLoaders: Set<string>;
  unfiltered: boolean;
  currentStagedVersionId: string | null;
  onStage: (version: ProjectVersionHit) => void;
}) {
  const versionListKey = `${slug}:${unfiltered ? "all" : "target"}`;
  const [limit, setLimit] = React.useState<{ key: string; count: number }>({
    key: versionListKey,
    count: VERSION_BATCH_SIZE,
  });
  const visibleCount =
    limit.key === versionListKey ? limit.count : VERSION_BATCH_SIZE;

  const sorted = React.useMemo(() => {
    return [...versions].sort((a, b) => {
      const aOk = versionMatchesTarget(a, targetLoaders, target.mcVersion);
      const bOk = versionMatchesTarget(b, targetLoaders, target.mcVersion);
      if (aOk !== bOk) return bOk ? 1 : -1;
      return 0;
    });
  }, [versions, target.mcVersion, targetLoaders]);

  const compatibleCount = sorted.filter((v) =>
    versionMatchesTarget(v, targetLoaders, target.mcVersion),
  ).length;
  const visible = sorted.slice(0, visibleCount);
  const hidden = Math.max(0, sorted.length - visible.length);

  if (versions.length === 0) {
    return (
      <p className="rounded-block border border-border bg-card/40 p-4 text-sm text-text-muted">
        {providerLabel} returned no versions for {target.loaderLabel}{" "}
        {target.mcVersion}.
      </p>
    );
  }

  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <div className="font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
          Pick a version
        </div>
        <span className="text-2xs text-text-faint">
          Compatible first · {compatibleCount} compatible · {versions.length}{" "}
          total
        </span>
      </div>
      <ul className="space-y-2">
        {visible.map((v) => (
          <VersionRow
            key={v.versionId}
            version={v}
            target={target}
            targetLoaders={targetLoaders}
            isCurrent={v.versionId === currentStagedVersionId}
            onStage={() => onStage(v)}
          />
        ))}
      </ul>
      {hidden > 0 ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() =>
            setLimit({
              key: versionListKey,
              count: Math.min(visibleCount + VERSION_BATCH_SIZE, sorted.length),
            })
          }
        >
          Show {Math.min(VERSION_BATCH_SIZE, hidden)} more
        </Button>
      ) : null}
    </div>
  );
}

function GalleryTab({
  images,
}: {
  images: { url: string; title: string | null; description: string | null }[];
}) {
  const [active, setActive] = React.useState(0);
  const current = images[Math.min(active, images.length - 1)];
  if (!current) return null;
  return (
    <div className="space-y-3">
      <figure className="overflow-hidden rounded-block border border-border-strong bg-muted/30">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={current.url}
          alt={current.title ?? "Screenshot"}
          className="max-h-80 w-full object-contain"
        />
        {current.title || current.description ? (
          <figcaption className="border-t border-border bg-card/60 px-3 py-2 text-xs text-text-secondary">
            {current.title ? (
              <span className="font-medium text-foreground">
                {current.title}
              </span>
            ) : null}
            {current.title && current.description ? " — " : null}
            {current.description}
          </figcaption>
        ) : null}
      </figure>
      {images.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {images.map((img, i) => (
            <button
              key={img.url}
              type="button"
              onClick={() => setActive(i)}
              aria-label={`View screenshot ${i + 1}`}
              aria-pressed={i === active}
              className={cn(
                "size-16 overflow-hidden rounded-block border bg-muted/30 transition-colors",
                i === active
                  ? "border-primary/70"
                  : "border-border hover:border-border-strong",
              )}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={img.url}
                alt=""
                className="size-full object-cover"
                loading="lazy"
              />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function VersionRow({
  version,
  target,
  targetLoaders,
  isCurrent,
  onStage,
}: {
  version: ProjectVersionHit;
  target: ModsTarget;
  targetLoaders: Set<string>;
  isCurrent: boolean;
  onStage: () => void;
}) {
  const loaderMatch =
    version.loaders.length === 0 ||
    version.loaders.some((l: string) => targetLoaders.has(l.toLowerCase()));
  const mcMatch =
    version.gameVersions.length === 0 ||
    version.gameVersions.includes(target.mcVersion);
  const file = version.files.find((f) => f.primary) ?? version.files[0];
  const published = formatUpdated(version.publishedAt);
  const requiredDeps = version.dependencies.filter(
    (d) => d.dependencyType === "required" && d.projectId,
  ).length;
  return (
    <li
      className={cn(
        "rounded-block border bg-muted/20 p-2.5 shadow-(--shadow-block-sm) transition-colors",
        isCurrent ? "border-primary/60 bg-primary/5" : "border-border-strong",
      )}
    >
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-display text-foreground">
          {version.versionNumber}
        </span>
        <Badge
          tone={version.versionType === "release" ? "primary" : "muted"}
          size="sm"
        >
          {version.versionType}
        </Badge>
        {!loaderMatch ? (
          <Badge tone="danger" size="sm">
            <ShieldAlert className="mr-1 size-3" /> Loader mismatch
          </Badge>
        ) : null}
        {!mcMatch ? (
          <Badge tone="warning" size="sm">
            <AlertTriangle className="mr-1 size-3" /> MC {target.mcVersion} not
            listed
          </Badge>
        ) : null}
        {isCurrent ? (
          <Badge tone="success" size="sm">
            <Pin className="mr-1 size-3" /> Currently staged
          </Badge>
        ) : null}
        {requiredDeps > 0 ? (
          <Badge tone="muted" size="sm" className="inline-flex items-center gap-1">
            <GitBranch className="size-3" aria-hidden /> +{requiredDeps}{" "}
            dependenc{requiredDeps === 1 ? "y" : "ies"}
          </Badge>
        ) : null}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs text-text-faint">
        <span className="font-mono">
          {version.loaders.join(", ") || "loader unknown"} ·{" "}
          {version.gameVersions.slice(0, 5).join(", ") || "MC unknown"}
        </span>
        {published ? <span>· {published}</span> : null}
        {file ? <span>· {formatBytes(file.sizeBytes)}</span> : null}
        <span>· {compactNumber(version.downloads)} downloads</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant={isCurrent ? "outline" : "primary"}
          disabled={isCurrent}
          onClick={onStage}
        >
          <Download className="size-4" />
          {isCurrent ? "Already staged" : `Stage ${version.versionNumber}`}
        </Button>
        {!isCurrent && requiredDeps > 0 ? (
          <span className="text-2xs text-text-faint">
            its required dependencies are added too
          </span>
        ) : null}
      </div>
    </li>
  );
}

function versionMatchesTarget(
  version: ProjectVersionHit,
  targetLoaders: Set<string>,
  mcVersion: string,
): boolean {
  const loaderMatch =
    version.loaders.length === 0 ||
    version.loaders.some((l: string) => targetLoaders.has(l.toLowerCase()));
  const mcMatch =
    version.gameVersions.length === 0 ||
    version.gameVersions.includes(mcVersion);
  return loaderMatch && mcMatch;
}

function ResultsSkeleton() {
  return (
    <ul className="grid gap-3 lg:grid-cols-2">
      {Array.from({ length: 4 }, (_, i) => (
        <li
          key={i}
          className="flex items-start gap-3 rounded-block border border-border bg-muted/20 p-3"
        >
          <Skeleton className="size-10" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        </li>
      ))}
    </ul>
  );
}

function compactNumber(value: number): string {
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}k`;
  return `${(value / 1_000_000).toFixed(1)}M`;
}

function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

// Provider dates can be empty strings on unresolved/partial responses;
// `formatRelativeTime` would render "Invalid Date" for those, so guard.
function formatUpdated(iso: string): string | null {
  if (!iso || Number.isNaN(new Date(iso).getTime())) return null;
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 60_000) return "just now";
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function prettyCategory(slug: string): string {
  return slug
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function formatSide(side: string): string {
  switch (side) {
    case "required":
      return "Server: required";
    case "optional":
      return "Server: optional";
    case "unsupported":
      return "Server: unsupported";
    default:
      return "Server: unknown";
  }
}
