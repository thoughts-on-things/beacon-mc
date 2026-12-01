import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import {
  CLIENT_PACK_LOADERS,
  type ClientModEntry,
} from "@beacon/shared/client-pack";

import {
  AddonResolveError,
  availableAddonProviders,
  getAddonProvider,
  type ModProviderId,
  type ProviderProjectSummary,
} from "../lib/addon-provider";
import { labelLoader } from "../lib/server-visual";
import { Icon } from "./icons";

type SearchState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; hits: ProviderProjectSummary[] };

/** Starter searches shown before the player types anything. */
const SUGGESTIONS = ["Sodium", "Shaders", "Minimap", "Performance", "Sound"] as const;

/** Loader ids providers lump into `categories`; hidden from the content tags. */
const LOADER_CATEGORIES = new Set<string>(CLIENT_PACK_LOADERS);

/**
 * A full-screen catalog search dialog for adding client-side mods on top of a
 * server's loadout. Rendered through a portal to `document.body` so it escapes
 * the sheet drawer's `transform` (which would otherwise trap a `position:fixed`
 * child inside the 440px drawer). Talks to an `AddonProvider` (Modrinth by
 * default); a picked mod resolves to a trust-gated `ClientModEntry` the launch
 * engine installs like any pack mod, filtered to the server's loader +
 * Minecraft version.
 */
export function ModSearch({
  serverName,
  loader,
  mcVersion,
  addedKeys,
  onAdd,
  onClose,
  provider,
}: {
  serverName: string;
  loader: string;
  mcVersion: string;
  /** projectId/slug of mods already in the pack or added, shown as "Added". */
  addedKeys: ReadonlySet<string>;
  /** A pick lands as one batch: the mod plus any required dependencies it
   *  pulls in, committed together so no half-added state can be persisted. */
  onAdd: (entries: ClientModEntry[]) => void;
  onClose: () => void;
  /** Which registered catalog to search. Omitted ⇒ Modrinth. */
  provider?: ModProviderId;
}) {
  // The catalogs this build can search. One entry ⇒ no source pills; the
  // CurseForge pill only exists when a key was baked in at build time.
  const sources = useMemo(() => availableAddonProviders(), []);
  const [providerId, setProviderId] = useState<ModProviderId>(() => {
    const wanted = provider ?? sources[0]!.id;
    return sources.some((s) => s.id === wanted) ? wanted : sources[0]!.id;
  });
  const source = getAddonProvider(providerId);
  const [query, setQuery] = useState("");
  const [state, setState] = useState<SearchState>({ status: "idle" });
  const [adding, setAdding] = useState<string | null>(null);
  const [notice, setNotice] = useState<
    { kind: "error" | "info"; text: string } | null
  >(null);

  // Debounced search. A guard flag drops a stale response so fast typing can't
  // flash an earlier query's results.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setState({ status: "idle" });
      return;
    }
    let active = true;
    setState({ status: "loading" });
    const id = setTimeout(() => {
      source
        .search({ query: q, loader, mcVersion })
        .then((hits) => {
          if (active) setState({ status: "ready", hits });
        })
        .catch(() => {
          if (active)
            setState({
              status: "error",
              message: `Couldn't reach ${source.label}. Try again.`,
            });
        });
    }, 280);
    return () => {
      active = false;
      clearTimeout(id);
    };
  }, [query, loader, mcVersion, source]);

  // Esc closes the dialog (it owns Esc while open — see the sheet's guard).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const add = async (project: ProviderProjectSummary) => {
    setAdding(project.projectId);
    setNotice(null);
    try {
      const resolved = await source.resolveForInstall({
        project,
        loader,
        mcVersion,
        coveredProjectIds: addedKeys,
      });
      if (!resolved) {
        setNotice({
          kind: "error",
          text: `No ${labelLoader(loader)} ${mcVersion} build of ${project.title} is available.`,
        });
        return;
      }
      // Required dependencies the pack / earlier add-ons don't already cover
      // ride along, so the launch never dies on "missing <dependency>".
      const deps = resolved.dependencies.filter(
        (d) => !addedKeys.has(d.projectId) && !addedKeys.has(d.slug),
      );
      onAdd([resolved.entry, ...deps]);
      if (deps.length > 0) {
        setNotice({
          kind: "info",
          text: `Also added ${listNames(deps.map((d) => d.title))} — required by ${project.title}.`,
        });
      }
    } catch (err) {
      setNotice({
        kind: "error",
        text:
          err instanceof AddonResolveError
            ? err.message
            : `Couldn't add ${project.title}. Try again.`,
      });
    } finally {
      setAdding(null);
    }
  };

  const resultCount = state.status === "ready" ? state.hits.length : null;

  const dialog = (
    <div className="modsearch-scrim" onClick={onClose}>
      <div
        className="modsearch"
        role="dialog"
        aria-modal="true"
        aria-label="Add client mods"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modsearch-head">
          <div className="modsearch-heading">
            <h2 className="modsearch-title">Add client mods</h2>
            <p className="modsearch-sub">
              For {serverName} · {labelLoader(loader)} {mcVersion}. They install next
              time you play.
            </p>
          </div>
          <button className="modsearch-close" onClick={onClose} aria-label="Close">
            <Icon.close width={18} height={18} />
          </button>
        </header>

        <div className="modsearch-searchbar">
          <div className="field modsearch-field">
            <Icon.search width={17} height={17} />
            <input
              autoFocus
              placeholder={`Search ${labelLoader(loader)} mods on ${source.label}`}
              value={query}
              spellCheck={false}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query ? (
              <button
                className="modsearch-clear"
                onClick={() => setQuery("")}
                aria-label="Clear search"
              >
                <Icon.close width={13} height={13} />
              </button>
            ) : null}
          </div>
          {sources.length > 1 ? (
            <div
              className="modsearch-sources"
              role="group"
              aria-label="Mod source"
            >
              {sources.map((s) => (
                <button
                  key={s.id}
                  className="modsearch-chip"
                  aria-pressed={s.id === providerId}
                  onClick={() => {
                    if (s.id === providerId) return;
                    // Same query, different catalog: the search effect
                    // re-runs off the new source; stale notices go.
                    setProviderId(s.id);
                    setNotice(null);
                  }}
                >
                  {s.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {notice ? (
          <div
            className={notice.kind === "error" ? "modsearch-error" : "modsearch-note"}
            role={notice.kind === "error" ? "alert" : "status"}
          >
            <Icon.info width={15} height={15} /> {notice.text}
          </div>
        ) : null}

        <div className="modsearch-results">
          {state.status === "idle" ? (
            <div className="modsearch-hint">
              <span className="modsearch-hint-ico" aria-hidden>
                <Icon.puzzle width={26} height={26} />
              </span>
              <p className="modsearch-hint-text">
                Bring your own client mods — shaders, minimaps, performance tweaks,
                sound packs, and more.
              </p>
              <div className="modsearch-chips">
                {SUGGESTIONS.map((s) => (
                  <button key={s} className="modsearch-chip" onClick={() => setQuery(s)}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : state.status === "loading" ? (
            <ModSearchSkeleton />
          ) : state.status === "error" ? (
            <div className="modsearch-state muted">{state.message}</div>
          ) : state.hits.length === 0 ? (
            <div className="modsearch-state muted">
              No compatible mods match “{query.trim()}”.
            </div>
          ) : (
            state.hits.map((hit) => (
              <ModSearchRow
                key={hit.projectId}
                hit={hit}
                added={addedKeys.has(hit.projectId) || addedKeys.has(hit.slug)}
                adding={adding === hit.projectId}
                onAdd={() => void add(hit)}
              />
            ))
          )}
        </div>

        <footer className="modsearch-foot">
          <span className="tele">
            {resultCount != null
              ? `${resultCount} result${resultCount === 1 ? "" : "s"}`
              : ""}
          </span>
          <span className="tele">Results from {source.label}</span>
        </footer>
      </div>
    </div>
  );

  return createPortal(dialog, document.body);
}

function ModSearchRow({
  hit,
  added,
  adding,
  onAdd,
}: {
  hit: ProviderProjectSummary;
  added: boolean;
  adding: boolean;
  onAdd: () => void;
}) {
  const tags = hit.categories
    .filter((c) => !LOADER_CATEGORIES.has(c))
    .slice(0, 2);
  return (
    <div className="modsearch-row">
      <ModHitIcon url={hit.iconUrl} name={hit.title} />
      <div className="modsearch-row-main">
        <div className="modsearch-row-head">
          <span className="modsearch-row-name" title={hit.title}>
            {hit.title}
          </span>
          {hit.author ? <span className="modsearch-row-by">by {hit.author}</span> : null}
        </div>
        {hit.description ? (
          <span className="modsearch-row-desc" title={hit.description}>
            {hit.description}
          </span>
        ) : null}
        <div className="modsearch-row-meta">
          <span className="modsearch-stat tnum">
            <Icon.download width={12} height={12} /> {compactNumber(hit.downloads)}
          </span>
          {tags.map((c) => (
            <span key={c} className="modsearch-cat">
              {c.replace(/-/g, " ")}
            </span>
          ))}
        </div>
      </div>
      {added ? (
        <span className="modsearch-added" title="Already added">
          <Icon.check width={15} height={15} /> Added
        </span>
      ) : (
        <button
          className="modsearch-add"
          onClick={onAdd}
          disabled={adding}
          title={`Add ${hit.title}`}
        >
          {adding ? (
            <Icon.spinner className="spin" width={14} height={14} />
          ) : (
            <Icon.plus width={15} height={15} />
          )}
          {adding ? "Adding" : "Add"}
        </button>
      )}
    </div>
  );
}

/** A mod's catalog icon, pixel-crisp; a package glyph when it has none or the
 *  CDN image fails. */
function ModHitIcon({ url, name }: { url: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  if (!url || failed) {
    return (
      <span className="modsearch-ico is-fallback" aria-hidden>
        <Icon.package width={20} height={20} />
      </span>
    );
  }
  return (
    <img
      className="modsearch-ico"
      src={url}
      alt={`${name} icon`}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

/** Shimmer rows while a search is in flight. */
function ModSearchSkeleton() {
  return (
    <div className="modsearch-skel" aria-hidden>
      {Array.from({ length: 5 }, (_, i) => (
        <div className="modsearch-skel-row" key={i}>
          <span className="modsearch-skel-ico" />
          <span className="modsearch-skel-lines">
            <span className="modsearch-skel-line" />
            <span className="modsearch-skel-line short" />
          </span>
        </div>
      ))}
    </div>
  );
}

/** ["A"] → "A", ["A","B"] → "A and B", ["A","B","C"] → "A, B and C". */
function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** 12345 → "12.3k", 1200000 → "1.2M". */
function compactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(n);
}
