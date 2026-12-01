// Resolving a Minecraft version + loader into the concrete install.
//
// `createVersionResolver(fetcher, platform)` implements the VersionResolver
// port: it fetches the Mojang version manifest + version JSON, the loader's
// profile (Fabric/Quilt), and the asset index, and folds them into a
// `VersionResolution` the planner can diff and `buildLaunchSpec` can run.
//
// Pure aside from the injected `Fetcher` — every parsing step is an exported
// pure function so it unit-tests against fixtures with no network. The parsers
// follow the real Mojang piston-meta and Fabric/Quilt meta shapes.
//
// Forge/NeoForge install via a binary-patching installer (running Java
// processors), so the resolver derives a verified official installer artifact;
// native code runs it later and this module merges the generated profile.

import type { ClientPackLoader, LaunchLoader } from "@beacon/shared/client-pack";

import type { Fetcher, VersionResolver } from "./ports.js";
import type {
  InstalledLoaderProfile,
  InstallerLaunchLoader,
  LoaderInstallerSpec,
  OsName,
  Platform,
  ResolvedArtifact,
  ResolvedInstance,
  VersionArgument,
  VersionResolution,
  VersionRule,
} from "./types.js";

export type { OsName, Platform };

/**
 * The JVM classpath separator for the host OS: ";" on Windows, ":" elsewhere
 * (matching `buildLaunchSpec`'s default). Derive it from the SAME `Platform` the
 * resolver is built with, so the classpath and the rule-filtering can't disagree
 * — a `:`-joined classpath is broken on Windows, where `:` follows a drive
 * letter (e.g. `C:\...`).
 */
export function classpathSeparatorFor(os: OsName): string {
  return os === "windows" ? ";" : ":";
}

const MOJANG_MANIFEST =
  "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const MOJANG_RESOURCES = "https://resources.download.minecraft.net";
const FABRIC_META = "https://meta.fabricmc.net/v2";
const QUILT_META = "https://meta.quiltmc.org/v3";
const NEOFORGE_MAVEN = "https://maven.neoforged.net/releases";
const FORGE_MAVEN = "https://maven.minecraftforge.net";

/* ── Mojang version JSON (the subset we consume) ─────────────────────── */
interface VersionManifest {
  versions: { id: string; url: string }[];
}
interface MojangFile {
  path: string;
  sha1: string;
  size: number;
  url: string;
}
interface MojangLibrary {
  name: string;
  downloads?: { artifact?: MojangFile; classifiers?: Record<string, MojangFile> };
  rules?: VersionRule[];
  /** Legacy (<= 1.18.2): maps an OS to a `classifiers` key, e.g. natives-windows. */
  natives?: Record<string, string>;
}
interface MojangVersion {
  downloads: { client: { url: string; sha1: string; size: number } };
  libraries: MojangLibrary[];
  assetIndex: { id: string; url: string; sha1: string; size: number };
  javaVersion?: { majorVersion: number };
  mainClass: string;
  arguments?: { game?: VersionArgument[]; jvm?: VersionArgument[] };
}
interface MojangAssetIndex {
  objects: Record<string, { hash: string; size: number }>;
}

/* ── Loader profile (Fabric + Quilt share this launcher-meta shape) ──── */
interface LoaderLibrary {
  name: string;
  /** Maven base URL; the artifact path is derived from `name`. */
  url?: string;
  sha1?: string;
  size?: number;
}
interface LoaderProfile {
  mainClass: string | { client?: string };
  libraries: LoaderLibrary[];
  arguments?: { game?: string[]; jvm?: string[] };
}

/* ── Rule evaluation ─────────────────────────────────────────────────── */

/** Whether a single rule's conditions hold for the platform. We enable no
 *  optional features (demo, custom resolution, quick-play), so a feature-gated
 *  rule never matches; `os.version` regexes aren't modelled and are ignored. */
function ruleMatches(rule: VersionRule, p: Platform): boolean {
  if (rule.features && Object.keys(rule.features).length > 0) return false;
  if (rule.os) {
    if (rule.os.name && rule.os.name !== p.os) return false;
    if (rule.os.arch && rule.os.arch !== p.arch) return false;
  }
  return true;
}

/** Mojang rule semantics: default deny; the last matching rule's action wins. */
export function rulesAllow(rules: VersionRule[] | undefined, p: Platform): boolean {
  if (!rules || rules.length === 0) return true;
  let allowed = false;
  for (const rule of rules) {
    if (ruleMatches(rule, p)) allowed = rule.action === "allow";
  }
  return allowed;
}

/* ── Maven coordinates ───────────────────────────────────────────────── */

/** `group:artifact:version[:classifier][@ext]` → a maven repo path. */
export function mavenPath(name: string): string {
  const at = name.split("@");
  const ext = at[1] ?? "jar";
  const parts = (at[0] ?? name).split(":");
  const group = parts[0] ?? "";
  const artifact = parts[1] ?? "";
  const version = parts[2] ?? "";
  const classifier = parts[3];
  const file = classifier
    ? `${artifact}-${version}-${classifier}.${ext}`
    : `${artifact}-${version}.${ext}`;
  return `${group.replace(/\./g, "/")}/${artifact}/${version}/${file}`;
}

function classifierOf(name: string): string | undefined {
  return (name.split("@")[0] ?? "").split(":")[3];
}

/** Modern natives ship as a separate library whose name carries a
 *  `natives-*` classifier (e.g. `org.lwjgl:lwjgl:3.3.3:natives-macos`). */
function isNativeLibrary(name: string): boolean {
  return (classifierOf(name) ?? "").startsWith("natives");
}

/* ── Argument flattening ─────────────────────────────────────────────── */

/** Flatten a Mojang `arguments.{jvm,game}` list to OS-applicable templates. */
export function flattenArguments(
  args: VersionArgument[] | undefined,
  p: Platform,
): string[] {
  if (!args) return [];
  const out: string[] = [];
  for (const arg of args) {
    if (typeof arg === "string") {
      out.push(arg);
    } else if (rulesAllow(arg.rules, p)) {
      out.push(...(Array.isArray(arg.value) ? arg.value : [arg.value]));
    }
  }
  return out;
}

/* ── Vanilla resolution ──────────────────────────────────────────────── */

export interface VanillaResolution {
  artifacts: ResolvedArtifact[];
  classpath: string[];
  mainClass: string;
  javaMajor: number;
  assetIndexId: string;
  assetIndexUrl: string;
  jvmArgs: string[];
  gameArgs: string[];
}

/** Default natives-classifier key for a legacy `natives` map value. */
function archBits(arch: string): string {
  return arch === "x86" ? "32" : "64";
}

/** Parse a Mojang version JSON into vanilla artifacts + launch metadata. */
export function parseVanillaVersion(
  version: MojangVersion,
  p: Platform,
): VanillaResolution {
  const artifacts: ResolvedArtifact[] = [];
  const classpath: string[] = [];

  // The vanilla client jar (last on the classpath).
  artifacts.push({
    kind: "client",
    path: "client.jar",
    url: version.downloads.client.url,
    sizeBytes: version.downloads.client.size,
    sha1: version.downloads.client.sha1,
  });

  for (const lib of version.libraries) {
    if (!rulesAllow(lib.rules, p)) continue;

    const artifact = lib.downloads?.artifact;
    if (artifact) {
      const native = isNativeLibrary(lib.name);
      const path = `libraries/${artifact.path}`;
      artifacts.push({
        kind: native ? "natives" : "library",
        path,
        url: artifact.url,
        sizeBytes: artifact.size,
        sha1: artifact.sha1,
      });
      // Natives go on the classpath too — not just extracted. Since LWJGL 3.4
      // (Minecraft 26.x) the client's NativeLibrariesBootstrap loads the LWJGL
      // natives straight from the natives jar on the classpath (LWJGL unpacks
      // them itself to `-Dorg.lwjgl.system.SharedLibraryExtractPath`), and the
      // version JSON points `-Djava.library.path` at a `${natives_directory}/java`
      // subdir we don't fill. A natives jar that's only extracted-and-excluded
      // is then invisible to the loader → `UnsatisfiedLinkError: liblwjgl.dylib`.
      // We still extract (`kind: "natives"`) for pre-3.4 versions, whose
      // `java.library.path=${natives_directory}` finds the unpacked tree; the
      // classpath entry is inert there because LWJGL resolves the library path
      // first. So: keep the extract, and always put the jar on the classpath.
      classpath.push(path);
    }

    // Legacy natives: an OS → classifier-key map alongside `classifiers`.
    const nativeKey = lib.natives?.[p.os];
    const classifiers = lib.downloads?.classifiers;
    if (nativeKey && classifiers) {
      const file = classifiers[nativeKey.replace("${arch}", archBits(p.arch))];
      if (file) {
        artifacts.push({
          kind: "natives",
          path: `libraries/${file.path}`,
          url: file.url,
          sizeBytes: file.size,
          sha1: file.sha1,
        });
      }
    }
  }

  classpath.push("client.jar");

  return {
    artifacts,
    classpath,
    mainClass: version.mainClass,
    javaMajor: version.javaVersion?.majorVersion ?? 0,
    assetIndexId: version.assetIndex.id,
    assetIndexUrl: version.assetIndex.url,
    jvmArgs: flattenArguments(version.arguments?.jvm, p),
    gameArgs: flattenArguments(version.arguments?.game, p),
  };
}

/* ── Loader (Fabric / Quilt) resolution ──────────────────────────────── */

export interface LoaderResolution {
  /** Loader libraries (all classpath). */
  artifacts: ResolvedArtifact[];
  classpath: string[];
  mainClass: string;
  jvmArgs: string[];
  gameArgs: string[];
}

/** Parse a Fabric/Quilt launcher profile into loader artifacts + overrides. */
export function parseLoaderProfile(profile: LoaderProfile): LoaderResolution {
  const artifacts: ResolvedArtifact[] = [];
  const classpath: string[] = [];

  for (const lib of profile.libraries) {
    const path = `libraries/${mavenPath(lib.name)}`;
    const base = (lib.url ?? "https://maven.fabricmc.net/").replace(/\/?$/, "/");
    artifacts.push({
      kind: "loader",
      path,
      url: base + mavenPath(lib.name),
      // Loader meta carries only md5 for many libs; size is often absent.
      sizeBytes: lib.size ?? 0,
      sha1: lib.sha1,
    });
    classpath.push(path);
  }

  const mainClass =
    typeof profile.mainClass === "string"
      ? profile.mainClass
      : (profile.mainClass.client ?? "");

  return {
    artifacts,
    classpath,
    mainClass,
    jvmArgs: profile.arguments?.jvm ?? [],
    gameArgs: profile.arguments?.game ?? [],
  };
}

/* ── Asset index resolution ──────────────────────────────────────────── */

/** Expand a Mojang asset index into per-object artifacts + the index file. */
export function parseAssetIndex(
  index: MojangAssetIndex,
  indexId: string,
  indexFile: { url: string; sha1: string; size: number },
): ResolvedArtifact[] {
  const artifacts: ResolvedArtifact[] = [
    {
      kind: "asset",
      path: `assets/indexes/${indexId}.json`,
      url: indexFile.url,
      sizeBytes: indexFile.size,
      sha1: indexFile.sha1,
    },
  ];
  // Content-addressed objects, de-duplicated by hash (many names share one).
  const seen = new Set<string>();
  for (const obj of Object.values(index.objects)) {
    if (seen.has(obj.hash)) continue;
    seen.add(obj.hash);
    const prefix = obj.hash.slice(0, 2);
    artifacts.push({
      kind: "asset",
      path: `assets/objects/${prefix}/${obj.hash}`,
      url: `${MOJANG_RESOURCES}/${prefix}/${obj.hash}`,
      sizeBytes: obj.size,
      sha1: obj.hash,
    });
  }
  return artifacts;
}

/* ── The port ────────────────────────────────────────────────────────── */

const LOADER_META: Partial<Record<ClientPackLoader, string>> = {
  fabric: FABRIC_META,
  quilt: QUILT_META,
};

const INSTALLER_LOADERS = new Set<LaunchLoader>(["forge", "neoforge"]);

function isInstallerLoader(loader: LaunchLoader): loader is InstallerLaunchLoader {
  return INSTALLER_LOADERS.has(loader);
}

function trimLoaderPrefix(loader: InstallerLaunchLoader, version: string): string {
  const trimmed = version.trim();
  const prefix = `${loader}-`;
  return trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
}

export function forgeBuildVersion(
  minecraftVersion: string,
  loaderVersion: string,
): string {
  const raw = loaderVersion.trim();
  const fullPrefix = `${minecraftVersion}-forge-`;
  if (raw.startsWith(fullPrefix)) return raw.slice(fullPrefix.length);
  const mcPrefix = `${minecraftVersion}-`;
  if (raw.startsWith(mcPrefix)) return raw.slice(mcPrefix.length);
  return raw;
}

export function installerMavenVersion(input: {
  loader: InstallerLaunchLoader;
  minecraftVersion: string;
  loaderVersion: string;
}): string {
  if (input.loader === "neoforge") {
    return trimLoaderPrefix(input.loader, input.loaderVersion);
  }
  return `${input.minecraftVersion}-${forgeBuildVersion(
    input.minecraftVersion,
    input.loaderVersion,
  )}`;
}

export function installedLoaderVersionId(input: {
  loader: InstallerLaunchLoader;
  minecraftVersion: string;
  loaderVersion: string;
}): string {
  if (input.loader === "neoforge") {
    return `neoforge-${trimLoaderPrefix(input.loader, input.loaderVersion)}`;
  }
  return `${input.minecraftVersion}-forge-${forgeBuildVersion(
    input.minecraftVersion,
    input.loaderVersion,
  )}`;
}

export function installerArtifactUrl(input: {
  loader: InstallerLaunchLoader;
  minecraftVersion: string;
  loaderVersion: string;
}): string {
  const version = installerMavenVersion(input);
  const name =
    input.loader === "neoforge"
      ? `net.neoforged:neoforge:${version}:installer`
      : `net.minecraftforge:forge:${version}:installer`;
  const base = input.loader === "neoforge" ? NEOFORGE_MAVEN : FORGE_MAVEN;
  return `${base}/${mavenPath(name)}`;
}

function filenameFromUrl(url: string): string {
  const parsed = new URL(url);
  const file = parsed.pathname.split("/").filter(Boolean).at(-1);
  if (!file) throw new Error(`Installer URL has no file name: ${url}`);
  return file;
}

function parseSha1(text: string): string {
  const sha1 = text.trim().split(/\s+/)[0] ?? "";
  if (!/^[a-f0-9]{40}$/i.test(sha1)) {
    throw new Error("Installer Maven sha1 was not a valid SHA-1 digest.");
  }
  return sha1.toLowerCase();
}

async function resolveInstallerSpec(input: {
  fetcher: Fetcher;
  loader: InstallerLaunchLoader;
  minecraftVersion: string;
  loaderVersion: string;
}): Promise<LoaderInstallerSpec> {
  const url = installerArtifactUrl(input);
  const sha1 = parseSha1(await input.fetcher.getText(`${url}.sha1`));
  const sizeBytes = (await input.fetcher.getContentLength?.(url)) ?? 0;
  const fileName = filenameFromUrl(url);
  const versionId = installedLoaderVersionId(input);
  return {
    loader: input.loader,
    minecraftVersion: input.minecraftVersion,
    loaderVersion: input.loaderVersion,
    versionId,
    artifact: {
      kind: "installer",
      path: `installers/${input.loader}/${fileName}`,
      url,
      sizeBytes,
      sha1,
    },
    profilePath: `versions/${versionId}/${versionId}.json`,
  };
}

function loaderLibraryClasspath(
  profile: InstalledLoaderProfile,
  platform: Platform,
): string[] {
  const out: string[] = [];
  for (const lib of profile.libraries ?? []) {
    if (!lib.name || !rulesAllow(lib.rules, platform)) continue;
    out.push(`libraries/${mavenPath(lib.name)}`);
  }
  return out;
}

/**
 * Modern Forge/NeoForge boot through BootstrapLauncher, which module-loads
 * every classpath entry whose file name is NOT covered by its `-DignoreList`
 * jvm arg. The list the installer profile ships ends with
 * `${version_name}.jar` because the vanilla launcher names its client jar
 * `versions/<id>/<id>.jar` — ours is `client.jar`, which matches nothing in
 * the list, so the raw obfuscated jar would join the boot module layer next
 * to the loader-patched client jars and crash the JVM at startup with a
 * module resolution conflict. Appending our jar name restores the vanilla
 * launcher's semantics: the unpatched client stays on the classpath (FML
 * expects it there) but is never module-loaded.
 */
const VANILLA_CLIENT_JAR = "client.jar";

export function withClientJarIgnored(jvmArgs: string[]): string[] {
  return jvmArgs.map((arg) =>
    arg.startsWith("-DignoreList=") ? `${arg},${VANILLA_CLIENT_JAR}` : arg,
  );
}

function uniqueOrder(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const path of paths) {
    if (seen.has(path)) continue;
    seen.add(path);
    out.push(path);
  }
  return out;
}

export function applyInstalledLoaderProfile(
  resolved: ResolvedInstance,
  profile: InstalledLoaderProfile,
  platform: Platform,
): ResolvedInstance {
  if (!resolved.loaderInstaller) return resolved;
  if (profile.id !== resolved.loaderInstaller.versionId) {
    throw new Error(
      `Installed loader profile mismatch: expected ${resolved.loaderInstaller.versionId}, got ${profile.id}.`,
    );
  }
  if (
    profile.inheritsFrom &&
    profile.inheritsFrom !== resolved.minecraft.version
  ) {
    throw new Error(
      `Installed loader inherits ${profile.inheritsFrom}, expected ${resolved.minecraft.version}.`,
    );
  }
  return {
    ...resolved,
    versionName: profile.id,
    mainClass: profile.mainClass,
    classpath: uniqueOrder([
      ...loaderLibraryClasspath(profile, platform),
      ...resolved.classpath,
    ]),
    jvmArgs: [
      ...resolved.jvmArgs,
      ...withClientJarIgnored(flattenArguments(profile.arguments?.jvm, platform)),
    ],
    gameArgs: [
      ...resolved.gameArgs,
      ...flattenArguments(profile.arguments?.game, platform),
    ],
  };
}

/** Detect the host platform from the Node/Tauri process, defaulting to a
 *  modern 64-bit target when it can't be determined. */
export function detectPlatform(): Platform {
  const proc = (globalThis as { process?: { platform?: string; arch?: string } })
    .process;
  const os: OsName =
    proc?.platform === "win32"
      ? "windows"
      : proc?.platform === "linux"
        ? "linux"
        : "osx";
  const arch = proc?.arch === "arm64" ? "arm64" : proc?.arch === "ia32" ? "x86" : "x64";
  return { os, arch };
}

/**
 * Build a `VersionResolver` over a `Fetcher`. The optional `platform` lets the
 * host pin the target (the launcher passes the real OS/arch); it defaults to
 * the current process.
 */
export function createVersionResolver(
  fetcher: Fetcher,
  platform: Platform = detectPlatform(),
): VersionResolver {
  return {
    async resolve({ minecraftVersion, loader, loaderVersion }): Promise<VersionResolution> {
      // 1. Mojang version JSON.
      const manifest = await fetcher.getJson<VersionManifest>(MOJANG_MANIFEST);
      const entry = manifest.versions.find((v) => v.id === minecraftVersion);
      if (!entry) {
        throw new Error(`Unknown Minecraft version: ${minecraftVersion}`);
      }
      const version = await fetcher.getJson<MojangVersion>(entry.url);
      const vanilla = parseVanillaVersion(version, platform);

      // 2. Assets (content-addressed objects + the index file).
      const assetIndex = await fetcher.getJson<MojangAssetIndex>(vanilla.assetIndexUrl);
      const assetArtifacts = parseAssetIndex(assetIndex, vanilla.assetIndexId, {
        url: version.assetIndex.url,
        sha1: version.assetIndex.sha1,
        size: version.assetIndex.size,
      });

      // 3. Loader. "vanilla" is the stock client — nothing to layer on.
      if (loader === "vanilla") {
        return {
          artifacts: [...vanilla.artifacts, ...assetArtifacts],
          mainClass: vanilla.mainClass,
          classpath: vanilla.classpath,
          assetIndexId: vanilla.assetIndexId,
          javaMajor: vanilla.javaMajor,
          jvmArgs: vanilla.jvmArgs,
          gameArgs: vanilla.gameArgs,
        };
      }

      if (isInstallerLoader(loader)) {
        const loaderInstaller = await resolveInstallerSpec({
          fetcher,
          loader,
          minecraftVersion,
          loaderVersion,
        });
        return {
          artifacts: [
            ...vanilla.artifacts,
            ...assetArtifacts,
            loaderInstaller.artifact,
          ],
          mainClass: vanilla.mainClass,
          classpath: vanilla.classpath,
          assetIndexId: vanilla.assetIndexId,
          javaMajor: vanilla.javaMajor,
          jvmArgs: vanilla.jvmArgs,
          gameArgs: vanilla.gameArgs,
          loaderInstaller,
        };
      }

      // Fabric/Quilt resolve straight from metadata; installer loaders were
      // handled above. Anything else is not a launchable client loader.
      const metaBase = LOADER_META[loader];
      if (!metaBase) {
        throw new Error(
          `Loader "${loader}" is not supported by Beacon Launcher.`,
        );
      }
      const profileUrl = `${metaBase}/versions/loader/${encodeURIComponent(
        minecraftVersion,
      )}/${encodeURIComponent(loaderVersion)}/profile/json`;
      const profile = await fetcher.getJson<LoaderProfile>(profileUrl);
      const loaderRes = parseLoaderProfile(profile);

      // The loader's main class launches the game; its libraries lead the
      // classpath, then vanilla libraries + the client jar.
      return {
        artifacts: [...vanilla.artifacts, ...loaderRes.artifacts, ...assetArtifacts],
        mainClass: loaderRes.mainClass || vanilla.mainClass,
        classpath: [...loaderRes.classpath, ...vanilla.classpath],
        assetIndexId: vanilla.assetIndexId,
        javaMajor: vanilla.javaMajor,
        jvmArgs: [...vanilla.jvmArgs, ...loaderRes.jvmArgs],
        gameArgs: [...vanilla.gameArgs, ...loaderRes.gameArgs],
      };
    },
  };
}
