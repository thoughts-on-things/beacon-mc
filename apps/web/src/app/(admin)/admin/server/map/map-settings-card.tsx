"use client";

import * as React from "react";
import { useFormStatus } from "react-dom";
import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  Map as MapIcon,
  RotateCw,
} from "lucide-react";

import type { MapConfig } from "@beacon/shared/map-config-service";
import {
  coerceVantageVersion,
  VANTAGE_FEATURE_VERSIONS,
  vantageSupports,
  type VantageFeature,
} from "@beacon/shared/vantage-version";
import {
  applyMapConfig,
  type MapConfigActionResult,
} from "@/lib/actions/map";
import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";
import { Switch } from "@thoughts-on-things/beacon-ui";

const THREAD_OPTIONS = [1, 2, 3, 4, 5, 6];
// Interval choices within the 15s–3600s range the verb accepts.
const INTERVAL_OPTIONS = [15, 30, 60, 120, 300, 600];
// Live-mode world scan cadence, within the 1s–300s range the verb accepts.
const SCAN_INTERVAL_OPTIONS = [2, 5, 10, 30, 60];
// 0 is "no floor of Beacon's own", which is what lets each dimension keep the
// lighting Vantage tuned for it — the Nether in particular is unreadable
// without its brighter floor. Any other value overrides all of them.
const AMBIENT_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: "Match the dimension" },
  { value: 0.1, label: "Dim" },
  { value: 0.25, label: "Low" },
  { value: 0.5, label: "Medium" },
  { value: 0.75, label: "High" },
  { value: 1, label: "Full" },
];
const RESOLUTION_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0.5, label: "Low" },
  { value: 1, label: "Normal" },
  { value: 2, label: "High" },
];

function formatInterval(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  return `${seconds / 60} min`;
}

// The full map config the panel round-trips: renderer selection plus the
// Vantage-specific knobs (see map.getConfig).
export type MapPanelConfig = Omit<MapConfig, "vantageVersion"> & {
  vantageVersion: string;
  vantageInstalledVersion: string;
  vantageCustomBinary: boolean;
};

// Map renderer + map-appearance config, rendered as a panel inside
// the unified config sidebar. Applies via a quick render-scheduler
// restart (~seconds) — appearance changes (caves/brightness) re-render
// the map on the next pass — so it keeps its own apply button rather
// than the env "Review changes" footer.
export function MapSettingsPanel({ current }: { current: MapPanelConfig }) {
  const [baseline, setBaseline] = React.useState(current);
  const [mode, setMode] = React.useState(current.mapMode);
  const [dimensions, setDimensions] = React.useState(current.mapDimensions);
  const [livePlayers, setLivePlayers] = React.useState(current.mapLivePlayers);
  const [desktopClients, setDesktopClients] = React.useState(
    current.mapDesktopClients,
  );
  const [netherCeiling, setNetherCeiling] = React.useState<number | null>(
    current.netherCeiling,
  );
  const [scanInterval, setScanInterval] = React.useState(
    current.vantageScanIntervalSeconds,
  );
  const [threads, setThreads] = React.useState(current.renderThreadCount);
  const [memoryMiB, setMemoryMiB] = React.useState(current.vantageMemoryMiB);
  const [interval, setInterval] = React.useState(current.renderIntervalSeconds);
  const [prebake, setPrebake] = React.useState(current.vantagePrebake);
  const [flush, setFlush] = React.useState(current.flushBeforeRender);
  const [caves, setCaves] = React.useState(current.renderCaves);
  const [ambient, setAmbient] = React.useState(current.ambientLight);
  const [flatView, setFlatView] = React.useState(current.defaultFlatView);
  const [resolution, setResolution] = React.useState(current.defaultResolution);
  const [tileChunks, setTileChunks] = React.useState(current.vantageTileChunks);
  const [radiusChunks, setRadiusChunks] = React.useState(current.vantageRadiusChunks);
  const [lightQuality, setLightQuality] = React.useState(current.vantageLightQuality);
  const [biomeBlend, setBiomeBlend] = React.useState(current.vantageBiomeBlend);
  const [caveY, setCaveY] = React.useState<number | null>(current.vantageCaveY);
  const [gzipLevel, setGzipLevel] = React.useState(current.vantageGzipLevel);
  const [versionMode, setVersionMode] = React.useState<"latest" | "pinned">(
    current.vantageVersion === "latest" ? "latest" : "pinned",
  );
  const [pinnedVersion, setPinnedVersion] = React.useState(
    current.vantageVersion === "latest"
      ? current.vantageInstalledVersion
      : current.vantageVersion,
  );
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [result, setResult] = React.useState<MapConfigActionResult | null>(
    null,
  );

  const normalizedPinnedVersion = coerceVantageVersion(pinnedVersion);
  const requestedVersion =
    versionMode === "latest"
      ? "latest"
      : (normalizedPinnedVersion ?? pinnedVersion.trim());
  const versionError =
    versionMode === "pinned" && normalizedPinnedVersion === null
      ? "Enter a release such as 0.4.0."
      : null;
  const installedVersionKnown =
    baseline.vantageInstalledVersion !== "" &&
    baseline.vantageInstalledVersion !== "unknown";
  const pinnedVersionMismatch =
    !baseline.vantageCustomBinary &&
    baseline.vantageVersion !== "latest" &&
    installedVersionKnown &&
    baseline.vantageInstalledVersion !== baseline.vantageVersion;

  // A setting whose CLI flag the running binary doesn't have is stored but
  // inert — Beacon degrades rather than crash-looping the map. Say so where
  // the switch is, since the map itself will simply look unchanged.
  const missing = (feature: VantageFeature): boolean =>
    installedVersionKnown &&
    !vantageSupports(baseline.vantageInstalledVersion, feature);

  const changed =
    mode !== baseline.mapMode ||
    dimensions !== baseline.mapDimensions ||
    livePlayers !== baseline.mapLivePlayers ||
    desktopClients !== baseline.mapDesktopClients ||
    netherCeiling !== baseline.netherCeiling ||
    scanInterval !== baseline.vantageScanIntervalSeconds ||
    threads !== baseline.renderThreadCount ||
    memoryMiB !== baseline.vantageMemoryMiB ||
    interval !== baseline.renderIntervalSeconds ||
    prebake !== baseline.vantagePrebake ||
    flush !== baseline.flushBeforeRender ||
    caves !== baseline.renderCaves ||
    ambient !== baseline.ambientLight ||
    flatView !== baseline.defaultFlatView ||
    resolution !== baseline.defaultResolution ||
    tileChunks !== baseline.vantageTileChunks ||
    radiusChunks !== baseline.vantageRadiusChunks ||
    lightQuality !== baseline.vantageLightQuality ||
    biomeBlend !== baseline.vantageBiomeBlend ||
    caveY !== baseline.vantageCaveY ||
    gzipLevel !== baseline.vantageGzipLevel ||
    requestedVersion !== baseline.vantageVersion;

  const submitAction = async (formData: FormData) => {
    formData.set("mapMode", mode);
    formData.set("mapDimensions", dimensions);
    formData.set("mapLivePlayers", livePlayers ? "true" : "false");
    formData.set(
      "mapDesktopClients",
      desktopClients ? "true" : "false",
    );
    formData.set(
      "netherCeiling",
      netherCeiling === null ? "keep" : String(netherCeiling),
    );
    formData.set("renderThreadCount", String(threads));
    formData.set("vantageMemoryMiB", String(memoryMiB));
    formData.set("renderIntervalSeconds", String(interval));
    formData.set("vantageScanIntervalSeconds", String(scanInterval));
    formData.set("vantagePrebake", prebake ? "true" : "false");
    formData.set("flushBeforeRender", flush ? "true" : "false");
    formData.set("renderCaves", caves ? "true" : "false");
    formData.set("ambientLight", String(ambient));
    formData.set("defaultFlatView", flatView ? "true" : "false");
    formData.set("defaultResolution", String(resolution));
    formData.set("vantageTileChunks", String(tileChunks));
    formData.set("vantageRadiusChunks", String(radiusChunks));
    formData.set("vantageLightQuality", lightQuality);
    formData.set("vantageBiomeBlend", biomeBlend ? "true" : "false");
    formData.set("vantageCaveY", caveY === null ? "full" : String(caveY));
    formData.set("vantageGzipLevel", String(gzipLevel));
    formData.set("vantageVersion", requestedVersion);
    const res = await applyMapConfig(null, formData);
    setResult(res);
    if (res.ok) {
      const next: MapPanelConfig = {
        mapMode: res.mapMode,
        mapDimensions: res.mapDimensions,
        mapLivePlayers: res.mapLivePlayers,
        mapDesktopClients: res.mapDesktopClients,
        netherCeiling: res.netherCeiling,
        renderThreadCount: res.renderThreadCount,
        vantageMemoryMiB: res.vantageMemoryMiB,
        renderIntervalSeconds: res.renderIntervalSeconds,
        vantageScanIntervalSeconds: res.vantageScanIntervalSeconds,
        vantagePrebake: res.vantagePrebake,
        flushBeforeRender: res.flushBeforeRender,
        renderCaves: res.renderCaves,
        ambientLight: res.ambientLight,
        defaultFlatView: res.defaultFlatView,
        defaultResolution: res.defaultResolution,
        vantageTileChunks: res.vantageTileChunks,
        vantageRadiusChunks: res.vantageRadiusChunks,
        vantageLightQuality: res.vantageLightQuality,
        vantageBiomeBlend: res.vantageBiomeBlend,
        vantageCaveY: res.vantageCaveY,
        vantageGzipLevel: res.vantageGzipLevel,
        vantageVersion: res.vantageVersion,
        vantageInstalledVersion: res.vantageInstalledVersion,
        vantageCustomBinary: res.vantageCustomBinary,
      };
      setBaseline(next);
      setMode(next.mapMode);
      setDimensions(next.mapDimensions);
      setLivePlayers(next.mapLivePlayers);
      setDesktopClients(next.mapDesktopClients);
      setNetherCeiling(next.netherCeiling);
      setScanInterval(next.vantageScanIntervalSeconds);
      setThreads(next.renderThreadCount);
      setMemoryMiB(next.vantageMemoryMiB);
      setInterval(next.renderIntervalSeconds);
      setPrebake(next.vantagePrebake);
      setFlush(next.flushBeforeRender);
      setCaves(next.renderCaves);
      setAmbient(next.ambientLight);
      setFlatView(next.defaultFlatView);
      setResolution(next.defaultResolution);
      setTileChunks(next.vantageTileChunks);
      setRadiusChunks(next.vantageRadiusChunks);
      setLightQuality(next.vantageLightQuality);
      setBiomeBlend(next.vantageBiomeBlend);
      setCaveY(next.vantageCaveY);
      setGzipLevel(next.vantageGzipLevel);
      setVersionMode(next.vantageVersion === "latest" ? "latest" : "pinned");
      setPinnedVersion(
        next.vantageVersion === "latest"
          ? next.vantageInstalledVersion
          : next.vantageVersion,
      );
      setConfirmOpen(false);
    }
  };

  return (
    <div className="space-y-4">
      <Field
        label={
          <PendingLabel
            text="Serving mode"
            pending={mode !== baseline.mapMode}
          />
        }
        htmlFor="map-mode"
        hint={
          mode === "live"
            ? "Live streams the world continuously: tiles bake the moment someone looks at them, stay cached across visits, and replace themselves on open maps after saved changes. Needs Vantage 0.7.0+; older versions fall back to scheduled automatically."
            : "Scheduled re-renders the whole explored world on a timer, whether or not anyone is looking at it. Changes appear after each pass instead of streaming in, and the full render is on disk up front."
        }
      >
        <NativeSelect
          id="map-mode"
          value={mode}
          onChange={(e) => setMode(e.target.value as "live" | "scheduled")}
          className="max-w-[15rem]"
        >
          <option value="live">Live streaming (recommended)</option>
          <option value="scheduled">Scheduled renders</option>
        </NativeSelect>
      </Field>

      <Field
        label={
          <PendingLabel
            text="Dimensions"
            pending={dimensions !== baseline.mapDimensions}
          />
        }
        htmlFor="map-dimensions"
        hint={
          dimensions === "all"
            ? mode === "live"
              ? "The Nether and the End get their own streams alongside the Overworld, and players switch between them on the map. Each runs a separate renderer process, but only the Overworld bakes terrain in the background — the others bake on demand, so a dimension nobody opens costs almost nothing."
              : "Every pass renders the Nether and the End alongside the Overworld, and players switch between them on the map. Passes take longer and the map takes more disk."
            : "Only the Overworld is mapped. The dimension switcher stays hidden."
        }
      >
        <NativeSelect
          id="map-dimensions"
          value={dimensions}
          onChange={(e) =>
            setDimensions(e.target.value as "all" | "overworld")
          }
          className="max-w-[15rem]"
        >
          <option value="all">Every dimension (recommended)</option>
          <option value="overworld">Overworld only</option>
        </NativeSelect>
        {dimensions === "all" && missing("dimensions") ? (
          <FeatureNotice
            feature="dimensions"
            installed={baseline.vantageInstalledVersion}
            behaviour="Beacon maps the Overworld only until then."
          />
        ) : null}
      </Field>

      <Field
        label={
          <PendingLabel
            text="Live players"
            pending={livePlayers !== baseline.mapLivePlayers}
          />
        }
        htmlFor="map-live-players"
        hint="Draw the people who are online where they are standing, with a roster that flies the camera to them. Beacon reads the positions from the server itself — nothing is read from player save files, spectators are left out, and the roster never reaches the public Atlas map. Tell your players the map exists."
      >
        <ToggleRow
          id="map-live-players"
          checked={livePlayers}
          onChange={setLivePlayers}
        />
        {livePlayers && mode === "live" && missing("livePlayers") ? (
          <FeatureNotice
            feature="livePlayers"
            installed={baseline.vantageInstalledVersion}
            behaviour="The live map keeps using the online players to decide which terrain to bake first, but nobody is drawn on it."
          />
        ) : null}
      </Field>

      <Field
        label={
          <PendingLabel
            text="Desktop map clients"
            pending={desktopClients !== baseline.mapDesktopClients}
          />
        }
        htmlFor="map-desktop-clients"
        hint="Let players open this world in Vantage Desktop (its Servers screen) instead of only in the browser. Each player generates their own connection token from their account page and can revoke it there; approved members only, and the same map the web viewer serves. This opens a token-gated endpoint on your beacon's public address, so leave it off if you would rather the map stayed behind the site."
      >
        <ToggleRow
          id="map-desktop-clients"
          checked={desktopClients}
          onChange={setDesktopClients}
        />
        {desktopClients && mode !== "live" ? (
          <p
            role="status"
            className="mt-2 rounded-block border border-warning/45 bg-warning/10 px-3 py-2 text-xs text-warning"
          >
            Desktop clients stream from the live sidecars, so this needs the
            serving mode above set to live streaming. On scheduled renders the
            endpoint stays closed.
          </p>
        ) : null}
      </Field>

      {mode === "live" ? (
        <Field
          label={
            <PendingLabel
              text="World scan interval"
              pending={scanInterval !== baseline.vantageScanIntervalSeconds}
            />
          }
          htmlFor="map-scan-interval"
          hint="How often the live sidecar checks the save for changed regions. Each check is a cheap file-metadata scan, so short intervals are fine; changed tiles re-bake only when someone views them."
        >
          <NativeSelect
            id="map-scan-interval"
            value={String(scanInterval)}
            onChange={(e) => setScanInterval(Number(e.target.value))}
            className="max-w-[12rem]"
          >
            {SCAN_INTERVAL_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {formatInterval(s)}
              </option>
            ))}
          </NativeSelect>
        </Field>
      ) : null}

      <Field
        label={
          <PendingLabel
            text={mode === "live" ? "Save cadence" : "Refresh interval"}
            pending={interval !== baseline.renderIntervalSeconds}
          />
        }
        htmlFor="map-interval"
        hint={
          mode === "live"
            ? "How often Beacon nudges loaded chunks to disk (with the flush toggle below) so terrain players are exploring right now reaches the live map without waiting for the game's autosave."
            : "How often the map checks for explored terrain and re-renders changed areas. Vantage's own live-watch doesn't work through the container boundary, so Beacon renders on this timer instead. Shorter feels more live; an unchanged world is skipped for free."
        }
      >
        <NativeSelect
          id="map-interval"
          value={String(interval)}
          onChange={(e) => setInterval(Number(e.target.value))}
          className="max-w-[12rem]"
        >
          {INTERVAL_OPTIONS.map((s) => (
            <option key={s} value={s}>
              {formatInterval(s)}
            </option>
          ))}
        </NativeSelect>
      </Field>

      <Field
        label={
          <PendingLabel
            text={mode === "live" ? "Background bake threads" : "Render threads"}
            pending={threads !== baseline.renderThreadCount}
          />
        }
        htmlFor="map-render-threads"
        hint={
          mode === "live"
            ? "Caps background tile bakes. When warm-up is on, Beacon reserves one additional slot for the viewer so a first look does not sit behind background work. Secondary dimensions and low-memory recovery use on-demand slots only."
            : "Higher renders the map faster but contends with the game for CPU and disk. 1 keeps map updates a quiet background trickle: the recommended default for a small server."
        }
      >
        <NativeSelect
          id="map-render-threads"
          value={String(threads)}
          onChange={(e) => setThreads(Number(e.target.value))}
          className="max-w-[12rem]"
        >
          {THREAD_OPTIONS.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </NativeSelect>
      </Field>

      <Field
        label={
          <PendingLabel
            text="Vantage memory"
            pending={memoryMiB !== baseline.vantageMemoryMiB}
          />
        }
        htmlFor="map-vantage-memory"
        hint="Hard ceiling for concurrent native tile working sets. This is deliberately independent of total host RAM so Minecraft keeps its share. 512 MiB is the safe default for a small shared server; larger tiles or more bake threads may need more."
      >
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="map-vantage-memory"
            className="w-28"
            type="number"
            min={64}
            max={8192}
            step={64}
            value={memoryMiB}
            onChange={(event) => setMemoryMiB(Number(event.target.value))}
          />
          <span className="font-mono text-xs text-text-faint">MiB</span>
        </div>
        {missing("memoryBudget") ? (
          <FeatureNotice
            feature="memoryBudget"
            installed={baseline.vantageInstalledVersion}
            behaviour="Beacon keeps the value stored, but that older renderer chooses its own memory budget."
          />
        ) : null}
      </Field>

      {mode === "live" ? (
        <Field
          label={
            <PendingLabel
              text="Background warm-up"
              pending={prebake !== baseline.vantagePrebake}
            />
          }
          htmlFor="map-vantage-prebake"
          hint="Bake nearby Overworld tiles while nobody is looking so the first view is fast. Turn this off on memory-constrained hosts: requested tiles still render and stay cached, but the map spends no bake budget while idle. The Nether and End are always on demand."
        >
          <ToggleRow
            id="map-vantage-prebake"
            checked={prebake}
            onChange={setPrebake}
          />
          {/* Vantage's own live default is warm-up *on*, so leaving this on is
              what an older binary already does. Turning it off is the setting
              that silently doesn't take. */}
          {!prebake && missing("prebake") ? (
            <FeatureNotice
              feature="prebake"
              installed={baseline.vantageInstalledVersion}
              behaviour="That renderer keeps warming tiles in the background until it is upgraded."
            />
          ) : null}
        </Field>
      ) : null}

      <Field
        label={
          <PendingLabel
            text="Flush chunks before render"
            pending={flush !== baseline.flushBeforeRender}
          />
        }
        htmlFor="map-flush"
        hint={
          mode === "live"
            ? "Nudge loaded chunks to disk (a gentle save-all) on the save cadence so terrain built by online players streams to the map promptly instead of waiting for the game's autosave. The save is asynchronous, so the cost is minimal. Turn off only if you want zero map-driven server commands."
            : "Nudge loaded chunks to disk (a gentle save-all) before each render so terrain built by online players appears within a render interval instead of waiting for the game's autosave. On by default; the save is asynchronous, so the cost is minimal. Turn off only if you want zero map-driven server commands."
        }
      >
        <ToggleRow id="map-flush" checked={flush} onChange={setFlush} />
      </Field>

      <div className="border-t border-border pt-4">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h3 className="font-display text-base text-foreground">
              Vantage render
            </h3>
            <p className="mt-1 text-xs text-text-faint">
              Shape the generated map, visual fidelity, and storage footprint.
            </p>
          </div>
          <Badge tone="primary" size="sm">
            Native
          </Badge>
        </div>

        <div className="space-y-5 rounded-lg border border-border bg-muted/25 p-4 shadow-(--shadow-field)">
          <Field
            label={
              <PendingLabel
                text="Vantage version"
                pending={requestedVersion !== baseline.vantageVersion}
              />
            }
            htmlFor="vantage-version-mode"
            hint={
              baseline.vantageCustomBinary
                ? "VANTAGE_BIN is set for this deployment. Beacon reports that custom build, so release-channel changes stay unavailable until the override is removed."
                : "Follow the newest stable, SHA-256-verified Linux release automatically, or pin a known-good version to hold or roll back. Applying a change downloads the release and re-renders incompatible cached output."
            }
            error={versionError}
          >
            <div className="flex flex-wrap items-center gap-2">
              <NativeSelect
                id="vantage-version-mode"
                className="max-w-[15rem]"
                value={versionMode}
                disabled={baseline.vantageCustomBinary}
                onChange={(event) => {
                  const nextMode = event.target.value as "latest" | "pinned";
                  setVersionMode(nextMode);
                  if (
                    nextMode === "pinned" &&
                    coerceVantageVersion(pinnedVersion) === null
                  ) {
                    setPinnedVersion(baseline.vantageInstalledVersion);
                  }
                }}
              >
                <option value="latest">Latest stable (recommended)</option>
                <option value="pinned">Pin a version</option>
              </NativeSelect>
              {versionMode === "pinned" ? (
                <Input
                  aria-label="Pinned Vantage version"
                  className="w-28 font-mono"
                  value={pinnedVersion}
                  disabled={baseline.vantageCustomBinary}
                  aria-invalid={versionError ? true : undefined}
                  placeholder="0.4.0"
                  spellCheck={false}
                  onChange={(event) => setPinnedVersion(event.target.value)}
                />
              ) : null}
              <Badge
                tone={
                  pinnedVersionMismatch
                    ? "warning"
                    : installedVersionKnown || baseline.vantageCustomBinary
                      ? "success"
                      : "muted"
                }
                size="sm"
              >
                {baseline.vantageCustomBinary
                  ? installedVersionKnown
                    ? `Custom build v${baseline.vantageInstalledVersion}`
                    : "Custom binary"
                  : installedVersionKnown
                    ? `Installed v${baseline.vantageInstalledVersion}`
                    : "Waiting for renderer"}
              </Badge>
            </div>
            {pinnedVersionMismatch ? (
              <p
                role="status"
                className="mt-2 rounded-block border border-warning/45 bg-warning/10 px-3 py-2 text-xs text-warning"
              >
                Pinned v{baseline.vantageVersion} is requested, but Beacon is
                retaining the last working v{baseline.vantageInstalledVersion}.
                Check the admin-rpc logs for the release or network error.
              </p>
            ) : null}
          </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={<PendingLabel text="Map radius" pending={radiusChunks !== baseline.vantageRadiusChunks} />}
                htmlFor="vantage-radius"
                hint="0 renders every explored chunk. Set a radius around world spawn to cap very large maps."
              >
                <div className="flex max-w-[15rem] items-center gap-2">
                  <Input id="vantage-radius" type="number" min={0} max={1_000_000} value={radiusChunks} onChange={(e) => setRadiusChunks(Number(e.target.value))} />
                  <span className="text-xs text-text-faint">chunks</span>
                </div>
              </Field>
              <Field
                label={<PendingLabel text="Tile span" pending={tileChunks !== baseline.vantageTileChunks} />}
                htmlFor="vantage-tile-chunks"
                hint="Chunks per streamed tile. 8 balances initial detail, memory, and request count."
              >
                <Input id="vantage-tile-chunks" className="max-w-[8rem]" type="number" min={1} max={32} value={tileChunks} onChange={(e) => setTileChunks(Number(e.target.value))} />
              </Field>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={<PendingLabel text="Lighting" pending={lightQuality !== baseline.vantageLightQuality} />}
                htmlFor="vantage-light"
                hint="Smooth lighting blends vertices like the game. Flat is faster and deliberately blockier."
              >
                <NativeSelect id="vantage-light" value={lightQuality} onChange={(e) => setLightQuality(e.target.value as "flat" | "smooth")}>
                  <option value="smooth">Smooth (recommended)</option>
                  <option value="flat">Flat</option>
                </NativeSelect>
              </Field>
              <Field
                label={<PendingLabel text="Biome blending" pending={biomeBlend !== baseline.vantageBiomeBlend} />}
                htmlFor="vantage-biome-blend"
                hint="Blend grass, foliage, and water colors across biome borders for vanilla-style gradients."
              >
                <ToggleRow id="vantage-biome-blend" checked={biomeBlend} onChange={setBiomeBlend} />
              </Field>
            </div>

            <Field
              label={<PendingLabel text="Cave geometry" pending={caveY !== baseline.vantageCaveY} />}
              htmlFor="vantage-caves-mode"
              hint="Surface mode culls hidden underground faces below Y 55. Full geometry enables Vantage's interactive depth-slice cave view at a larger storage cost. A custom cutoff gives precise control."
            >
              <div className="flex flex-wrap items-center gap-2">
                <NativeSelect
                  id="vantage-caves-mode"
                  className="max-w-[14rem]"
                  value={caveY === null ? "full" : caveY === 55 ? "surface" : "custom"}
                  onChange={(e) => setCaveY(e.target.value === "full" ? null : e.target.value === "surface" ? 55 : 0)}
                >
                  <option value="surface">Surface only (Y 55)</option>
                  <option value="full">Full cave geometry</option>
                  <option value="custom">Custom cutoff</option>
                </NativeSelect>
                {caveY !== null && caveY !== 55 ? (
                  <Input aria-label="Custom cave cutoff Y" className="w-28" type="number" min={-2048} max={2048} value={caveY} onChange={(e) => setCaveY(Number(e.target.value))} />
                ) : null}
              </div>
            </Field>

            {dimensions === "all" ? (
              <Field
                label={
                  <PendingLabel
                    text="Nether roof cut"
                    pending={netherCeiling !== baseline.netherCeiling}
                  />
                }
                htmlFor="vantage-nether-ceiling"
                hint="The Nether is sealed by bedrock from about Y 104 up, so a map that keeps it is a flat grey plate. Cutting there opens the caverns and leaves fortresses (which top out near Y 90) intact. Keep the lid only if people built on the roof."
              >
                <div className="flex flex-wrap items-center gap-2">
                  <NativeSelect
                    id="vantage-nether-ceiling"
                    className="max-w-[14rem]"
                    value={
                      netherCeiling === null
                        ? "keep"
                        : netherCeiling === 104
                          ? "default"
                          : "custom"
                    }
                    onChange={(e) =>
                      setNetherCeiling(
                        e.target.value === "keep"
                          ? null
                          : e.target.value === "default"
                            ? 104
                            : 120,
                      )
                    }
                  >
                    <option value="default">Open the caverns (Y 104)</option>
                    <option value="custom">Custom cut</option>
                    <option value="keep">Keep the lid</option>
                  </NativeSelect>
                  {netherCeiling !== null && netherCeiling !== 104 ? (
                    <Input
                      aria-label="Custom Nether roof cut Y"
                      className="w-28"
                      type="number"
                      min={0}
                      max={255}
                      value={netherCeiling}
                      onChange={(e) => setNetherCeiling(Number(e.target.value))}
                    />
                  ) : null}
                </div>
              </Field>
            ) : null}

            <Field
              label={<PendingLabel text="Compression" pending={gzipLevel !== baseline.vantageGzipLevel} />}
              htmlFor="vantage-gzip"
              hint="Higher produces smaller map tiles but spends more CPU during each render. 9 is the upstream balance."
            >
              <NativeSelect id="vantage-gzip" className="max-w-[15rem]" value={String(gzipLevel)} onChange={(e) => setGzipLevel(Number(e.target.value))}>
                {Array.from({ length: 12 }, (_, i) => i + 1).map((level) => (
                  <option key={level} value={level}>
                    {level}{level === 1 ? " · fastest" : level === 9 ? " · balanced" : level === 12 ? " · smallest" : ""}
                  </option>
                ))}
              </NativeSelect>
            </Field>
        </div>

        <div className="mt-5 space-y-4">
          <h3 className="font-display text-base text-foreground">Viewer defaults</h3>

          <Field
            label={
              <PendingLabel
                text="Ambient brightness"
                pending={ambient !== baseline.ambientLight}
              />
            }
            htmlFor="map-ambient"
            hint="Minimum light every block receives, regardless of in-game lighting. “Match the dimension” uses the lighting Vantage tuned per dimension, which is what keeps the Nether from reading as a black plate. Raise it to make caves and night-time areas more visible everywhere."
          >
            <NativeSelect
              id="map-ambient"
              value={String(ambient)}
              onChange={(e) => setAmbient(Number(e.target.value))}
              className="max-w-[12rem]"
            >
              {AMBIENT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </Field>

          <Field
            label={
              <PendingLabel
                text="Default view"
                pending={flatView !== baseline.defaultFlatView}
              />
            }
            htmlFor="map-default-view"
            hint="The camera a first-time viewer starts in. Each visitor's own choice overrides this afterwards."
          >
            <NativeSelect
              id="map-default-view"
              value={flatView ? "flat" : "perspective"}
              onChange={(e) => setFlatView(e.target.value === "flat")}
              className="max-w-[12rem]"
            >
              <option value="perspective">3D (perspective)</option>
              <option value="flat">Flat (top-down)</option>
            </NativeSelect>
          </Field>

          <Field
            label={
              <PendingLabel
                text="Default quality"
                pending={resolution !== baseline.defaultResolution}
              />
            }
            htmlFor="map-resolution"
            hint="The render resolution a first-time viewer starts at. Higher looks sharper but is heavier on the viewer's device. Visitors can change it themselves on the map."
          >
            <NativeSelect
              id="map-resolution"
              value={String(resolution)}
              onChange={(e) => setResolution(Number(e.target.value))}
              className="max-w-[12rem]"
            >
              {RESOLUTION_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
      </div>

      {result?.ok ? (
        <p
          role="status"
          className="inline-flex items-center gap-2 rounded-block border border-success/45 bg-success/10 px-3 py-2 text-sm text-success"
        >
          <CheckCircle2 className="size-4 shrink-0" aria-hidden />
          {result.reloaded
            ? result.mapMode === "live"
              ? `Live map restarted with ${formatInstalledVantage(result.vantageInstalledVersion, result.vantageCustomBinary)}: ${result.vantageMemoryMiB} MiB, ${result.renderThreadCount} background thread${result.renderThreadCount === 1 ? "" : "s"}, warm-up ${result.vantagePrebake ? "on" : "off"}.`
              : `Renderer restarted with ${formatInstalledVantage(result.vantageInstalledVersion, result.vantageCustomBinary)}: ${result.vantageMemoryMiB} MiB, refresh every ${formatInterval(result.renderIntervalSeconds)}, ${result.renderThreadCount} thread${result.renderThreadCount === 1 ? "" : "s"}.`
            : `Stored: applies on the next renderer start.`}
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-text-faint">
          Current: Vantage
          {installedVersionKnown
            ? ` v${baseline.vantageInstalledVersion}`
            : ""}
          {baseline.vantageCustomBinary
            ? " · custom binary"
            : baseline.vantageVersion === "latest"
              ? " · latest stable"
              : ` · pinned to v${baseline.vantageVersion}`}
          {" · "}
          {baseline.mapMode === "live" ? "live streaming" : "scheduled renders"}
          {" · "}
          {baseline.mapDimensions === "all"
            ? "every dimension"
            : "overworld only"}
          {baseline.mapLivePlayers ? " · live players" : ""}
          {baseline.mapDesktopClients ? " · desktop clients" : ""}
          {" · "}
          {baseline.vantageRadiusChunks === 0
            ? "whole world"
            : `${baseline.vantageRadiusChunks}-chunk radius`} ·{" "}
          {baseline.vantageTileChunks}-chunk tiles
          {baseline.mapMode === "live"
            ? ` · scan every ${formatInterval(baseline.vantageScanIntervalSeconds)}`
            : ` · refresh every ${formatInterval(baseline.renderIntervalSeconds)}`}
          {" · "}
          {baseline.vantageMemoryMiB} MiB · {baseline.renderThreadCount} thread
          {baseline.renderThreadCount === 1 ? "" : "s"}
          {baseline.mapMode === "live"
            ? ` · warm-up ${baseline.vantagePrebake ? "on" : "off"}`
            : ""}
        </p>
        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <Button
            type="button"
            variant="primary"
            disabled={!changed || versionError !== null}
            title={
              versionError ?? (changed ? undefined : "No changes to apply")
            }
            onClick={() => {
              setResult(null);
              setConfirmOpen(true);
            }}
          >
            <RotateCw />
            {mode === "live" ? "Apply & restart map" : "Apply & re-render"}
          </Button>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="inline-flex items-center gap-2">
                <MapIcon className="size-5 text-primary" />
                Apply map settings
              </DialogTitle>
              <DialogDescription>
                {mode === "live"
                  ? "The live map sidecar restarts (about 10 seconds). Players stay connected and the Minecraft server is not restarted. An appearance change clears the tile cache, so areas re-bake the next time someone views them."
                  : "The render scheduler restarts (about 10 seconds) and re-renders the map. Players stay connected and the Minecraft server is not restarted. An appearance change can take a few minutes to fully re-render."}
              </DialogDescription>
            </DialogHeader>
            <div className="rounded-block border border-border-strong bg-muted/30 px-3 py-2 text-sm space-y-2">
              <div className="font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
                Change
              </div>
              {mode !== baseline.mapMode ? (
                <ChangeRow
                  label="serving-mode"
                  from={baseline.mapMode}
                  to={mode}
                />
              ) : null}
              {dimensions !== baseline.mapDimensions ? (
                <ChangeRow
                  label="dimensions"
                  from={baseline.mapDimensions === "all" ? "every" : "overworld"}
                  to={dimensions === "all" ? "every" : "overworld"}
                />
              ) : null}
              {livePlayers !== baseline.mapLivePlayers ? (
                <ChangeRow
                  label="live-players"
                  from={baseline.mapLivePlayers ? "on" : "off"}
                  to={livePlayers ? "on" : "off"}
                />
              ) : null}
              {desktopClients !== baseline.mapDesktopClients ? (
                <ChangeRow
                  label="desktop-clients"
                  from={baseline.mapDesktopClients ? "on" : "off"}
                  to={desktopClients ? "on" : "off"}
                />
              ) : null}
              {netherCeiling !== baseline.netherCeiling ? (
                <ChangeRow
                  label="nether-ceiling"
                  from={formatCeiling(baseline.netherCeiling)}
                  to={formatCeiling(netherCeiling)}
                />
              ) : null}
              {scanInterval !== baseline.vantageScanIntervalSeconds ? (
                <ChangeRow
                  label="scan-interval"
                  from={formatInterval(baseline.vantageScanIntervalSeconds)}
                  to={formatInterval(scanInterval)}
                />
              ) : null}
              {interval !== baseline.renderIntervalSeconds ? (
                <ChangeRow
                  label={mode === "live" ? "save-cadence" : "refresh-interval"}
                  from={formatInterval(baseline.renderIntervalSeconds)}
                  to={formatInterval(interval)}
                />
              ) : null}
              {threads !== baseline.renderThreadCount ? (
                <ChangeRow
                  label="render-threads"
                  from={String(baseline.renderThreadCount)}
                  to={String(threads)}
                />
              ) : null}
              {memoryMiB !== baseline.vantageMemoryMiB ? (
                <ChangeRow
                  label="vantage-memory"
                  from={`${baseline.vantageMemoryMiB} MiB`}
                  to={`${memoryMiB} MiB`}
                />
              ) : null}
              {prebake !== baseline.vantagePrebake ? (
                <ChangeRow
                  label="background-warm-up"
                  from={baseline.vantagePrebake ? "on" : "off"}
                  to={prebake ? "on" : "off"}
                />
              ) : null}
              {flush !== baseline.flushBeforeRender ? (
                <ChangeRow
                  label="flush-before-render"
                  from={baseline.flushBeforeRender ? "on" : "off"}
                  to={flush ? "on" : "off"}
                />
              ) : null}
              {caves !== baseline.renderCaves ? (
                <ChangeRow
                  label="render-caves"
                  from={baseline.renderCaves ? "on" : "off"}
                  to={caves ? "on" : "off"}
                />
              ) : null}
              {ambient !== baseline.ambientLight ? (
                <ChangeRow
                  label="ambient-brightness"
                  from={String(baseline.ambientLight)}
                  to={String(ambient)}
                />
              ) : null}
              {flatView !== baseline.defaultFlatView ? (
                <ChangeRow
                  label="default-view"
                  from={baseline.defaultFlatView ? "flat" : "3D"}
                  to={flatView ? "flat" : "3D"}
                />
              ) : null}
              {resolution !== baseline.defaultResolution ? (
                <ChangeRow
                  label="default-quality"
                  from={String(baseline.defaultResolution)}
                  to={String(resolution)}
                />
              ) : null}
              {tileChunks !== baseline.vantageTileChunks ? (
                <ChangeRow label="vantage-tile-span" from={String(baseline.vantageTileChunks)} to={String(tileChunks)} />
              ) : null}
              {radiusChunks !== baseline.vantageRadiusChunks ? (
                <ChangeRow label="vantage-radius" from={String(baseline.vantageRadiusChunks)} to={String(radiusChunks)} />
              ) : null}
              {lightQuality !== baseline.vantageLightQuality ? (
                <ChangeRow label="vantage-lighting" from={baseline.vantageLightQuality} to={lightQuality} />
              ) : null}
              {biomeBlend !== baseline.vantageBiomeBlend ? (
                <ChangeRow label="vantage-biome-blend" from={baseline.vantageBiomeBlend ? "on" : "off"} to={biomeBlend ? "on" : "off"} />
              ) : null}
              {caveY !== baseline.vantageCaveY ? (
                <ChangeRow label="vantage-caves" from={formatCaveY(baseline.vantageCaveY)} to={formatCaveY(caveY)} />
              ) : null}
              {gzipLevel !== baseline.vantageGzipLevel ? (
                <ChangeRow label="vantage-compression" from={String(baseline.vantageGzipLevel)} to={String(gzipLevel)} />
              ) : null}
              {requestedVersion !== baseline.vantageVersion ? (
                <ChangeRow
                  label="vantage-version"
                  from={formatVantageVersion(baseline.vantageVersion)}
                  to={formatVantageVersion(requestedVersion)}
                />
              ) : null}
            </div>
            <form action={submitAction}>
              {result && !result.ok ? (
                <p
                  role="alert"
                  className="mt-3 rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
                >
                  {result.error}
                </p>
              ) : null}
              <DialogFooter>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setConfirmOpen(false)}
                >
                  Cancel
                </Button>
                <SubmitButton />
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}

const FEATURE_NAMES: Record<VantageFeature, string> = {
  memoryBudget: "Memory budgets",
  liveServer: "Live streaming",
  prebake: "Background warm-up controls",
  lodToggle: "Low-resolution overview controls",
  focusFile: "Prebake around players",
  dimensions: "Every dimension",
  livePlayers: "Live players",
};

// Same shape as the pinned-version mismatch note above: the setting is saved
// either way, so this explains what the map will actually do in the meantime
// rather than blocking the change.
function FeatureNotice({
  feature,
  installed,
  behaviour,
}: {
  feature: VantageFeature;
  installed: string;
  behaviour: string;
}) {
  return (
    <p
      role="status"
      className="mt-2 rounded-block border border-warning/45 bg-warning/10 px-3 py-2 text-xs text-warning"
    >
      {FEATURE_NAMES[feature]} needs Vantage v
      {VANTAGE_FEATURE_VERSIONS[feature].join(".")}; v{installed} is installed.{" "}
      {behaviour} Switch the version below to latest stable to pick it up.
    </p>
  );
}

function PendingLabel({ text, pending }: { text: string; pending: boolean }) {
  return (
    <span className="inline-flex items-center gap-2">
      {text}
      {pending ? (
        <Badge tone="warning" size="sm">
          Pending
        </Badge>
      ) : null}
    </span>
  );
}

function ToggleRow({
  id,
  checked,
  onChange,
}: {
  id: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
      <span className="text-sm text-text-secondary">
        {checked ? "On" : "Off"}
      </span>
    </div>
  );
}

function ChangeRow({
  label,
  from,
  to,
}: {
  label: string;
  from: string;
  to: string;
}) {
  return (
    <div className="inline-flex items-center gap-2 font-mono text-foreground">
      <span>{label}</span>
      <span className="text-text-faint">{from}</span>
      <ArrowRight className="size-3 text-text-faint" aria-hidden />
      <span className="text-foreground">{to}</span>
    </div>
  );
}

function formatCaveY(value: number | null): string {
  if (value === null) return "full";
  return `below Y ${value}`;
}

function formatCeiling(value: number | null): string {
  return value === null ? "keep" : `Y ${value}`;
}

function formatVantageVersion(value: string): string {
  return value === "latest" ? "latest stable" : `v${value}`;
}

function formatInstalledVantage(
  version: string,
  customBinary: boolean,
): string {
  const known = version !== "" && version !== "unknown";
  if (customBinary) return known ? `custom Vantage v${version}` : "custom Vantage";
  return known ? `Vantage v${version}` : "Vantage";
}

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" disabled={pending}>
      {pending ? (
        <Loader2 className="animate-(--animate-block-spin)" />
      ) : (
        <ArrowRight />
      )}
      {pending ? "Applying…" : "Confirm"}
    </Button>
  );
}
