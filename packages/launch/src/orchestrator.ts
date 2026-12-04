// The launch pipeline: resolve -> plan -> execute -> java -> spawn.
//
// `runLaunch` sequences the whole thing over the injected ports, reporting
// progress as it goes. It contains no I/O of its own; swapping in the
// in-memory ports from `./testing` exercises the entire flow in a unit test,
// and the same code drives a real launch once the native ports land.

import type { PlayTarget } from "@thoughts-on-things/beacon-protocol/play";
import { clientModKey, type ClientModEntry } from "@beacon/shared/client-pack";

import { buildLaunchSpec } from "./launch-spec.js";
import { manifestUrl, resolveInstance, type LoadoutManifest } from "./manifest.js";
import { planInstance } from "./plan.js";
import type { LaunchHandle, LaunchPorts } from "./ports.js";
import {
  applyInstalledLoaderProfile,
  detectPlatform,
  type Platform,
} from "./version-resolver.js";
import type { PlayerIdentity } from "./types.js";

/** Parallel download lanes. Enough to hide per-file round-trips on the asset
 *  phase without hammering the CDN; the host's HTTP client pools connections. */
const DOWNLOAD_CONCURRENCY = 8;

export interface RunLaunchOptions {
  /** The signed-in player, threaded into the launch command. */
  identity?: PlayerIdentity;
  /** Max heap in MiB (from user settings, eventually). */
  maxMemoryMib?: number;
  /** Classpath separator for the host OS — ";" on Windows, ":" elsewhere
   *  (default). Derive it from the same `Platform` the resolver was built with
   *  (see `classpathSeparatorFor`) so the two never disagree. */
  classpathSeparator?: string;
  /** Same platform used to build the VersionResolver; needed when merging an
   *  installer-generated Forge/NeoForge launcher profile. */
  platform?: Platform;
  /** Stable keys (`clientModKey`) of OPTIONAL mods the player has opted out of.
   *  Required mods are never skippable — a key here that names a required mod is
   *  ignored — so the pack's baseline always installs. The pruned mods drop out
   *  of the resolved set, so the planner then removes them from `mods/` and never
   *  downloads them. */
  disabledModKeys?: readonly string[];
  /** Client-side mods the player added on top of the server's loadout (from the
   *  launcher's Modrinth search). Merged into the fetched manifest before the
   *  opt-outs above and before the trust validation + download — so they install
   *  exactly like a pack mod. The server's pack wins on a slug clash (even one
   *  the player has opted out of, so the opt-out sticks), and extras are ignored
   *  on a vanilla manifest (nothing to load them). */
  extraModEntries?: readonly ClientModEntry[];
  /** Provider-resolved replacements for mods already present in the beacon's
   *  pack. The launcher uses this to swap an incompatible/stale file for a
   *  build verified for the manifest's Minecraft version. Unknown projects are
   *  ignored; pack ownership fields (`required` and `reason`) always win. */
  modVersionEntries?: readonly ClientModEntry[];
  /** Extra JVM arguments from user settings, appended after the resolved/loader
   *  args (Java reads last-wins, so a power user can override an earlier flag). */
  extraJvmArgs?: readonly string[];
  /** Initial game window size from user settings; both must be set to apply. */
  windowWidth?: number;
  windowHeight?: number;
}

/**
 * Take a `beacon://play` target all the way to a spawned JVM. Throws on a
 * bad/untrusted manifest or a download hash mismatch; the host surfaces that
 * to the user. Returns the process handle from the spawner.
 */
export async function runLaunch(
  target: PlayTarget,
  ports: LaunchPorts,
  options: RunLaunchOptions = {},
): Promise<LaunchHandle> {
  const { fetcher, versionResolver, files, java, spawner, progress } = ports;

  // 1. Resolve the full install.
  progress.report({ phase: "resolve", completedBytes: 0, totalBytes: 0 });
  const fetched = await fetcher.getJson<LoadoutManifest>(manifestUrl(target));
  // Merge extras BEFORE applying opt-outs: extras dedupe against the full
  // pack, so a stale extra that the server has since adopted as an optional
  // pack mod is dropped here — and the player's opt-out of that pack mod then
  // actually keeps it off (extras are required, so the opt-out pass below
  // never touches them).
  const manifest = withOptionalModsDisabled(
    mergeExtraMods(
      applyModVersionEntries(fetched, options.modVersionEntries),
      options.extraModEntries,
    ),
    options.disabledModKeys,
  );
  const version = await versionResolver.resolve({
    minecraftVersion: manifest.mcVersion,
    loader: manifest.loader,
    loaderVersion: manifest.loaderVersion,
  });
  let resolved = resolveInstance({ manifest, loadoutId: target.loadoutId, version });

  // 2. Diff against disk.
  progress.report({ phase: "plan", completedBytes: 0, totalBytes: 0 });
  const local = await files.list();
  const plan = planInstance(resolved, local);

  // 3. Execute: prune stale mods, then download + verify the missing (the store
  // hashes and extracts as it writes). Downloads run with bounded concurrency —
  // a fresh install is thousands of small asset objects, and one-at-a-time would
  // pay a round-trip per file and read as hung on first launch.
  for (const action of plan.actions) {
    if (action.kind === "remove") await files.remove(action.path);
  }

  const downloads = plan.actions.flatMap((a) => (a.kind === "download" ? [a.artifact] : []));
  const totalBytes = plan.downloadBytes;
  let completedBytes = 0;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < downloads.length) {
      const artifact = downloads[next++]!;
      progress.report({ phase: "download", completedBytes, totalBytes, detail: artifact.path });
      await files.fetch(artifact);
      completedBytes += artifact.sizeBytes;
      progress.report({ phase: "download", completedBytes, totalBytes, detail: artifact.path });
    }
  };
  const lanes = Math.min(DOWNLOAD_CONCURRENCY, downloads.length);
  await Promise.all(Array.from({ length: lanes }, worker));

  // 4. Ensure a compatible Java runtime.
  progress.report({ phase: "java", completedBytes, totalBytes });
  const javaPath = await java.ensure(plan.java.major);

  // 4b. Installer-backed loaders (Forge/NeoForge) use their official installer
  // to run binary-patching processors inside this hermetic instance. The
  // installer returns the generated launcher profile, which we then merge into
  // the already-resolved vanilla metadata before building the JVM command.
  if (resolved.loaderInstaller) {
    if (!ports.loaderInstaller) {
      throw new Error(
        `${resolved.loader.kind} needs an installer-capable launcher build.`,
      );
    }
    progress.report({
      phase: "loader",
      completedBytes,
      totalBytes,
      detail: resolved.loaderInstaller.versionId,
    });
    const profile = await ports.loaderInstaller.install({
      javaPath,
      spec: resolved.loaderInstaller,
    });
    resolved = applyInstalledLoaderProfile(
      resolved,
      profile,
      options.platform ?? detectPlatform(),
    );
  }

  // 5. Build the command and spawn.
  progress.report({ phase: "spawn", completedBytes, totalBytes });
  const spec = buildLaunchSpec({
    resolved,
    instanceDir: files.instanceDir(),
    javaPath,
    identity: options.identity,
    maxMemoryMib: options.maxMemoryMib,
    classpathSeparator: options.classpathSeparator,
    extraJvmArgs: options.extraJvmArgs,
    windowWidth: options.windowWidth,
    windowHeight: options.windowHeight,
  });
  const handle = await spawner.spawn(spec);

  progress.report({ phase: "done", completedBytes: totalBytes, totalBytes });
  return handle;
}

/** Replace only matching pack mods with provider-resolved versions. This is a
 * narrow seam rather than a caller-supplied manifest override: the beacon still
 * owns the pack membership, loader, Minecraft version, and required/optional
 * policy. The final manifest goes through `resolveInstance`'s trust gate. */
export function applyModVersionEntries(
  manifest: LoadoutManifest,
  replacements: readonly ClientModEntry[] | undefined,
): LoadoutManifest {
  if (!replacements || replacements.length === 0 || manifest.loader === "vanilla") {
    return manifest;
  }
  const byKey = new Map(replacements.map((mod) => [clientModKey(mod), mod]));
  let changed = false;
  const mods = manifest.mods.map((original) => {
    const replacement = byKey.get(clientModKey(original));
    if (!replacement || replacement.versionId === original.versionId) return original;
    changed = true;
    return {
      ...replacement,
      required: original.required,
      reason: original.reason,
    };
  });
  return changed ? { ...manifest, mods } : manifest;
}

/**
 * Drop the player's opted-out OPTIONAL mods from a fetched manifest. Required
 * mods are never removed (the pack's baseline is non-negotiable), so a key that
 * names a required mod is a no-op. Returns the manifest unchanged when nothing
 * is disabled, so the common path allocates nothing.
 */
export function withOptionalModsDisabled(
  manifest: LoadoutManifest,
  disabledModKeys: readonly string[] | undefined,
): LoadoutManifest {
  if (!disabledModKeys || disabledModKeys.length === 0) return manifest;
  const disabled = new Set(disabledModKeys);
  const mods = manifest.mods.filter(
    (mod) => mod.required || !disabled.has(clientModKey(mod)),
  );
  if (mods.length === manifest.mods.length) return manifest;
  return { ...manifest, mods };
}

/**
 * Layer the player's own add-on mods on top of a loadout manifest. The server's
 * pack is authoritative: an extra whose `clientModKey` or slug already appears
 * in the pack is dropped, so the merge can never introduce the duplicate the
 * trust validation would reject (nor shadow a curated mod). Merge against the
 * FULL fetched pack, before any opt-outs: deduping against an already-pruned
 * pack would resurrect a disabled optional mod through its stale extra
 * (`runLaunch` composes in that order). Extras only apply to
 * a modded manifest — a "vanilla" one declares nothing to load them, so they're
 * ignored there (the launcher only offers add-ons on a modded server). Returns
 * the manifest unchanged when there's nothing to add, so the common path
 * allocates nothing. The merged mods still pass the full trust gate in
 * `resolveInstance`, so an extra from an untrusted host is rejected before any
 * fetch, exactly like a pack mod.
 */
export function mergeExtraMods(
  manifest: LoadoutManifest,
  extraModEntries: readonly ClientModEntry[] | undefined,
): LoadoutManifest {
  if (!extraModEntries || extraModEntries.length === 0) return manifest;
  if (manifest.loader === "vanilla") return manifest;
  const additions = extraModsNotInPack(manifest.mods, extraModEntries);
  if (additions.length === 0) return manifest;
  return { ...manifest, mods: [...manifest.mods, ...additions] };
}

/** Remove player extras shadowed by a server pack, using the same identity and
 * slug semantics as `mergeExtraMods`. Exported so hosts can preflight only the
 * mods the engine will actually install; a stale duplicate must not block play
 * before this merge gets a chance to discard it. */
export function extraModsNotInPack(
  packMods: readonly ClientModEntry[],
  extraModEntries: readonly ClientModEntry[],
): ClientModEntry[] {
  const seenKeys = new Set(packMods.map((m) => clientModKey(m)));
  const seenSlugs = new Set(
    packMods.map((m) => m.slug.toLowerCase()).filter(Boolean),
  );
  const additions: ClientModEntry[] = [];
  for (const mod of extraModEntries) {
    const key = clientModKey(mod);
    const slug = mod.slug.toLowerCase();
    if (seenKeys.has(key) || (slug && seenSlugs.has(slug))) continue;
    seenKeys.add(key);
    if (slug) seenSlugs.add(slug);
    additions.push(mod);
  }
  return additions;
}
