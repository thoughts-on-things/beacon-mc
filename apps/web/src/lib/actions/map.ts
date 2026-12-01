"use server";

import { revalidatePath } from "next/cache";
import { coerceVantageVersion } from "@beacon/shared/vantage-version";
import { requireAdmin } from "../auth-guards";
import { rpc, RpcError } from "../rpc";

export type MapConfigActionResult =
  | {
      ok: true;
      mapMode: "live" | "scheduled";
      mapDimensions: "all" | "overworld";
      mapLivePlayers: boolean;
      mapDesktopClients: boolean;
      netherCeiling: number | null;
      renderThreadCount: number;
      vantageMemoryMiB: number;
      renderIntervalSeconds: number;
      vantageScanIntervalSeconds: number;
      vantagePrebake: boolean;
      flushBeforeRender: boolean;
      renderCaves: boolean;
      ambientLight: number;
      defaultFlatView: boolean;
      defaultResolution: number;
      vantageTileChunks: number;
      vantageRadiusChunks: number;
      vantageLightQuality: "flat" | "smooth";
      vantageBiomeBlend: boolean;
      vantageCaveY: number | null;
      vantageGzipLevel: number;
      vantageVersion: string;
      vantageInstalledVersion: string;
      vantageCustomBinary: boolean;
      reloaded: boolean;
    }
  | { ok: false; error: string };

// Applies the Vantage renderer config via the `map.applyConfig`
// verb. Unlike the server-settings recreate flow this stays on the
// page (the render scheduler restarts in seconds), so the action
// returns the result for in-place feedback and revalidates the page so
// a later navigation reads the persisted value.
export async function applyMapConfig(
  _prev: MapConfigActionResult | null,
  formData: FormData,
): Promise<MapConfigActionResult> {
  const me = await requireAdmin();
  const mapMode = String(formData.get("mapMode") ?? "").trim();
  const mapDimensions = String(formData.get("mapDimensions") ?? "").trim();
  const mapLivePlayers =
    String(formData.get("mapLivePlayers") ?? "").trim() === "true";
  const mapDesktopClients =
    String(formData.get("mapDesktopClients") ?? "").trim() === "true";
  const ceilingValue = String(formData.get("netherCeiling") ?? "").trim();
  const netherCeiling = ceilingValue === "keep" ? null : Number(ceilingValue);
  const renderThreadCount = Number(
    String(formData.get("renderThreadCount") ?? "").trim(),
  );
  const vantageMemoryMiB = Number(
    String(formData.get("vantageMemoryMiB") ?? "").trim(),
  );
  const renderIntervalSeconds = Number(
    String(formData.get("renderIntervalSeconds") ?? "").trim(),
  );
  const vantageScanIntervalSeconds = Number(
    String(formData.get("vantageScanIntervalSeconds") ?? "").trim(),
  );
  const vantagePrebake =
    String(formData.get("vantagePrebake") ?? "").trim() === "true";
  const flushBeforeRender =
    String(formData.get("flushBeforeRender") ?? "").trim() === "true";
  const renderCaves =
    String(formData.get("renderCaves") ?? "").trim() === "true";
  const defaultFlatView =
    String(formData.get("defaultFlatView") ?? "").trim() === "true";
  const ambientLight = Number(
    String(formData.get("ambientLight") ?? "").trim(),
  );
  const defaultResolution = Number(
    String(formData.get("defaultResolution") ?? "").trim(),
  );
  const vantageTileChunks = Number(formData.get("vantageTileChunks"));
  const vantageRadiusChunks = Number(formData.get("vantageRadiusChunks"));
  const vantageLightQuality = String(formData.get("vantageLightQuality"));
  const vantageBiomeBlend = formData.get("vantageBiomeBlend") === "true";
  const caveValue = String(formData.get("vantageCaveY"));
  const vantageCaveY = caveValue === "full" ? null : Number(caveValue);
  const vantageGzipLevel = Number(formData.get("vantageGzipLevel"));
  const vantageVersion = coerceVantageVersion(formData.get("vantageVersion"));
  if (mapMode !== "live" && mapMode !== "scheduled") {
    return { ok: false, error: "Map mode must be live or scheduled." };
  }
  if (mapDimensions !== "all" && mapDimensions !== "overworld") {
    return {
      ok: false,
      error: "Dimensions must be every dimension or the overworld only.",
    };
  }
  if (
    netherCeiling !== null &&
    (!Number.isInteger(netherCeiling) ||
      netherCeiling < 0 ||
      netherCeiling > 255)
  ) {
    return {
      ok: false,
      error: "The Nether roof cut must be between Y 0 and Y 255.",
    };
  }
  if (
    !Number.isInteger(vantageScanIntervalSeconds) ||
    vantageScanIntervalSeconds < 1 ||
    vantageScanIntervalSeconds > 300
  ) {
    return {
      ok: false,
      error: "Live scan interval must be between 1 and 300 seconds.",
    };
  }
  if (
    !Number.isInteger(renderThreadCount) ||
    renderThreadCount < 1 ||
    renderThreadCount > 6
  ) {
    return { ok: false, error: "Render thread count must be between 1 and 6." };
  }
  if (
    !Number.isInteger(vantageMemoryMiB) ||
    vantageMemoryMiB < 64 ||
    vantageMemoryMiB > 8192
  ) {
    return {
      ok: false,
      error: "Vantage memory must be between 64 and 8,192 MiB.",
    };
  }
  if (
    !Number.isInteger(renderIntervalSeconds) ||
    renderIntervalSeconds < 15 ||
    renderIntervalSeconds > 3600
  ) {
    return {
      ok: false,
      error: "Refresh interval must be between 15 and 3600 seconds.",
    };
  }
  if (!Number.isFinite(ambientLight) || ambientLight < 0 || ambientLight > 1) {
    return { ok: false, error: "Brightness must be between 0 and 1." };
  }
  if (![0.5, 1, 2].includes(defaultResolution)) {
    return { ok: false, error: "Default quality must be 0.5, 1, or 2." };
  }
  if (
    !Number.isInteger(vantageTileChunks) ||
    vantageTileChunks < 1 ||
    vantageTileChunks > 32
  ) {
    return {
      ok: false,
      error: "Vantage tile span must be between 1 and 32 chunks.",
    };
  }
  if (
    !Number.isInteger(vantageRadiusChunks) ||
    vantageRadiusChunks < 0 ||
    vantageRadiusChunks > 1_000_000
  ) {
    return {
      ok: false,
      error: "Vantage radius must be between 0 and 1,000,000 chunks.",
    };
  }
  if (vantageLightQuality !== "flat" && vantageLightQuality !== "smooth") {
    return { ok: false, error: "Vantage lighting must be flat or smooth." };
  }
  if (
    vantageCaveY !== null &&
    (!Number.isInteger(vantageCaveY) ||
      vantageCaveY < -2048 ||
      vantageCaveY > 2048)
  ) {
    return {
      ok: false,
      error: "Vantage cave cutoff must be between -2048 and 2048.",
    };
  }
  if (
    !Number.isInteger(vantageGzipLevel) ||
    vantageGzipLevel < 1 ||
    vantageGzipLevel > 12
  ) {
    return {
      ok: false,
      error: "Vantage compression must be between 1 and 12.",
    };
  }
  if (vantageVersion === null) {
    return {
      ok: false,
      error: "Choose latest stable or enter a release such as 0.5.0.",
    };
  }
  try {
    const res = await rpc.call(
      "map.applyConfig",
      {
        mapMode,
        mapDimensions,
        mapLivePlayers,
        mapDesktopClients,
        netherCeiling,
        renderThreadCount,
        vantageMemoryMiB,
        renderIntervalSeconds,
        vantageScanIntervalSeconds,
        vantagePrebake,
        flushBeforeRender,
        renderCaves,
        ambientLight,
        defaultFlatView,
        defaultResolution,
        vantageTileChunks,
        vantageRadiusChunks,
        vantageLightQuality,
        vantageBiomeBlend,
        vantageCaveY,
        vantageGzipLevel,
        vantageVersion,
      },
      { userId: me.session.user.id, requestId: crypto.randomUUID() },
    );
    revalidatePath("/admin/server/map");
    return {
      ok: true,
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
      reloaded: res.reloaded,
    };
  } catch (err) {
    const msg =
      err instanceof RpcError
        ? `${err.code}: ${err.message}`
        : err instanceof Error
          ? err.message
          : String(err);
    return { ok: false, error: msg };
  }
}
