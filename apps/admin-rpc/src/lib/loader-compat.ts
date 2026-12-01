// Pre-flight loader/Minecraft-version compatibility check.
//
// A loader switch is expensive: it takes a full world backup, then
// stops and recreates the container: and a *doomed* switch wastes
// minutes before failing. The classic case: a brand-new Minecraft
// release the mod loaders haven't caught up to. NeoForge in particular
// publishes per-Minecraft-version builds and lags new releases, so
// `TYPE=NEOFORGE` against a too-new Minecraft fails inside the container
// with "Unable to find suitable version".
//
// This module asks each mod loader's own metadata API whether a build
// exists *before* the switch is enqueued, so the verb can reject an
// impossible switch immediately instead of after a backup + recreate.
//
// The recreate handler's rollback (operations-executor) is the real
// safety net: a failed switch always reverts cleanly. This check is
// purely "fail faster, with a better message", so its semantics are
// deliberately conservative:
//   - `incompatible`: a reliable API gave a definitive "no". The verb
//     hard-rejects the switch.
//   - `unknown`: the API was unreachable or unparseable, or the
//     version scheme isn't one we can map. The switch proceeds and the
//     recreate rollback covers a genuine failure.
//   - `compatible`: a build exists.
// A network or parse error never becomes `compatible`: a flaky check
// must not bless a switch it couldn't actually verify.

import type { ServerLoader } from "@beacon/shared/server-loader";

export type LoaderCompat =
  | { status: "compatible" }
  | { status: "incompatible"; reason: string }
  | { status: "unknown"; note: string };

// Injectable for tests: production uses `defaultFetchJson`.
export type FetchJson = (url: string) => Promise<unknown>;

export type LoaderCompatDeps = {
  fetchJson?: FetchJson;
};

const FETCH_TIMEOUT_MS = 8_000;

async function defaultFetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.json();
}

// "latest"/"snapshot"/unset can't be pre-validated: itzg resolves them
// at install time against whatever is newest.
function isPinnedVersion(v: string): boolean {
  const t = v.trim().toLowerCase();
  return t !== "" && t !== "latest" && t !== "snapshot";
}

// Checks whether `loader` has a build for Minecraft `mcVersion`. Only the
// mod loaders are checked: vanilla and the Paper family track Minecraft
// closely and itzg resolves them at install time.
export async function checkLoaderCompat(
  loader: ServerLoader,
  mcVersion: string,
  deps: LoaderCompatDeps = {},
): Promise<LoaderCompat> {
  if (loader.kind !== "mod") return { status: "compatible" };

  if (!isPinnedVersion(mcVersion)) {
    return {
      status: "unknown",
      note: `Minecraft version is "${mcVersion.trim() || "(unset)"}": itzg resolves it at install time, so loader compatibility can't be checked ahead.`,
    };
  }

  const fetchJson = deps.fetchJson ?? defaultFetchJson;
  try {
    switch (loader.id) {
      case "fabric":
        return await checkGameVersionList(
          "https://meta.fabricmc.net/v2/versions/game",
          "Fabric",
          "meta.fabricmc.net",
          mcVersion,
          fetchJson,
        );
      case "quilt":
        return await checkGameVersionList(
          "https://meta.quiltmc.org/v3/versions/game",
          "Quilt",
          "meta.quiltmc.org",
          mcVersion,
          fetchJson,
        );
      case "forge":
        return await checkForge(mcVersion, fetchJson);
      case "neoforge":
        return await checkNeoForge(mcVersion, fetchJson);
      default:
        return {
          status: "unknown",
          note: `no compatibility source for ${loader.label}`,
        };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: "unknown",
      note: `couldn't reach the ${loader.label} version metadata (${msg}): proceeding without a pre-flight check.`,
    };
  }
}

// Fabric and Quilt both expose `/versions/game` as a JSON array of
// `{ version, stable }`. A Minecraft version present in that list has
// loader builds available (the loader itself is largely Minecraft-version
// agnostic: intermediary mappings exist for every listed game version).
async function checkGameVersionList(
  url: string,
  label: string,
  host: string,
  mcVersion: string,
  fetchJson: FetchJson,
): Promise<LoaderCompat> {
  const body = await fetchJson(url);
  if (!Array.isArray(body)) {
    return { status: "unknown", note: `${host} returned an unexpected shape` };
  }
  const found = body.some(
    (e) =>
      e !== null &&
      typeof e === "object" &&
      (e as { version?: unknown }).version === mcVersion,
  );
  return found
    ? { status: "compatible" }
    : {
        status: "incompatible",
        reason: `${label} has no build for Minecraft ${mcVersion} (per ${host}). Pick a different loader or Minecraft version.`,
      };
}

// Forge's `promotions_slim.json` keys its `promos` object by the exact
// Minecraft version string: `<mcVersion>-latest` / `<mcVersion>-recommended`.
async function checkForge(
  mcVersion: string,
  fetchJson: FetchJson,
): Promise<LoaderCompat> {
  const body = await fetchJson(
    "https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json",
  );
  const promos = (body as { promos?: unknown })?.promos;
  if (promos === null || typeof promos !== "object") {
    return {
      status: "unknown",
      note: "files.minecraftforge.net returned an unexpected shape",
    };
  }
  const has =
    `${mcVersion}-latest` in promos || `${mcVersion}-recommended` in promos;
  return has
    ? { status: "compatible" }
    : {
        status: "incompatible",
        reason: `Forge has no build for Minecraft ${mcVersion} (per files.minecraftforge.net). Pick a different loader or Minecraft version.`,
      };
}

// NeoForge's modern version strings embed the full three-part Minecraft
// version: a build for Minecraft 26.1.2 is `26.1.2.<n>`, and one for a drop
// with no patch number spells the zero out — Minecraft 26.2 is `26.2.0.<n>`
// — with a `-beta`/`-rc` suffix for pre-releases. Padding matters: matching
// "26.1." verbatim would count 26.1.2's stable builds as builds for 26.1,
// which only ever had betas. Builds for the legacy "1.x" Minecraft scheme
// used a different mapping (MC 1.21.1 → NeoForge 21.1.x) that this code
// does not replicate: for a "1.x" Minecraft version we return `unknown`
// and let the recreate rollback catch a genuine failure.
export function neoForgeBuildPrefix(mcVersion: string): string | null {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(mcVersion.trim());
  if (!m || m[1] === "1") return null;
  return `${m[1]}.${m[2]}.${m[3] ?? "0"}.`;
}

async function checkNeoForge(
  mcVersion: string,
  fetchJson: FetchJson,
): Promise<LoaderCompat> {
  const prefix = neoForgeBuildPrefix(mcVersion);
  if (prefix === null) {
    return {
      status: "unknown",
      note: `NeoForge's version mapping for Minecraft ${mcVersion} isn't pre-checked: relying on the recreate rollback.`,
    };
  }
  const body = await fetchJson(
    "https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge",
  );
  const versions = (body as { versions?: unknown })?.versions;
  if (!Array.isArray(versions)) {
    return {
      status: "unknown",
      note: "maven.neoforged.net returned an unexpected shape",
    };
  }
  const matching = versions.filter(
    (v): v is string => typeof v === "string" && v.startsWith(prefix),
  );
  if (matching.length === 0) {
    return {
      status: "incompatible",
      reason: `NeoForge publishes no build for Minecraft ${mcVersion} (per maven.neoforged.net). Pick a different loader or Minecraft version.`,
    };
  }
  // itzg installs NeoForge "latest", which resolves to the latest
  // *stable* build: a pre-release (`-beta`/`-rc`) does not count. A
  // Minecraft version with only pre-release NeoForge builds therefore
  // fails the switch, which is exactly what the user hit.
  const stable = matching.filter((v) => !v.includes("-"));
  if (stable.length === 0) {
    // `matching` is ascending (maven version order), so the last entry
    // is the newest pre-release.
    const newest = matching[matching.length - 1];
    return {
      status: "incompatible",
      reason: `NeoForge has only pre-release builds for Minecraft ${mcVersion} (newest: ${newest}, per maven.neoforged.net). The loader switch installs the latest *stable* NeoForge, which doesn't exist yet for ${mcVersion}: wait for a stable NeoForge release.`,
    };
  }
  return { status: "compatible" };
}
