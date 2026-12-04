import assert from "node:assert/strict";
import { test } from "node:test";

import type { ClientModEntry, ClientPack } from "@beacon/shared/client-pack";
import { buildPlayUri, parsePlayUri } from "@thoughts-on-things/beacon-protocol/play";

import { manifestUrl } from "./manifest.js";
import {
  applyModVersionEntries,
  extraModsNotInPack,
  mergeExtraMods,
  runLaunch,
} from "./orchestrator.js";
import {
  CollectingProgress,
  MemoryFetcher,
  MemoryFileStore,
  RecordingSpawner,
  StubLoaderInstaller,
  StubVersionResolver,
  memoryPorts,
  simpleHash,
} from "./testing.js";
import type { ResolvedArtifact, VersionResolution } from "./types.js";

/** sha1 the MemoryFetcher's default body for a url hashes to (so verify passes). */
const hashOf = (url: string) => simpleHash(new TextEncoder().encode(url));

function manifestWithMod(downloadUrl: string): ClientPack {
  return {
    name: "Forgewright client",
    summary: null,
    mcVersion: "1.21.4",
    loader: "fabric",
    loaderVersion: "0.16.9",
    hash: "abc",
    mods: [
      {
        provider: "modrinth",
        projectId: "p",
        slug: "sodium",
        title: "Sodium",
        iconUrl: null,
        versionId: "v1",
        versionNumber: "0.6",
        fileName: "sodium-0.6.jar",
        downloadUrl,
        sha1: hashOf(downloadUrl),
        sha512: "deadbeef",
        fileSizeBytes: downloadUrl.length,
        required: true,
        reason: "performance",
      },
    ],
  };
}

/** The required-mod manifest plus one OPTIONAL mod, for the opt-out tests. */
function manifestWithOptionalMod(): ClientPack {
  const base = manifestWithMod("https://cdn.modrinth.com/sodium-0.6.jar");
  const url = "https://cdn.modrinth.com/iris-1.7.jar";
  return {
    ...base,
    mods: [
      ...base.mods,
      {
        provider: "modrinth",
        projectId: "iris",
        slug: "iris",
        title: "Iris Shaders",
        iconUrl: null,
        versionId: "v-iris",
        versionNumber: "1.7",
        fileName: "iris-1.7.jar",
        downloadUrl: url,
        sha1: hashOf(url),
        sha512: "deadbeef",
        fileSizeBytes: url.length,
        required: false,
        reason: "shaders",
      },
    ],
  };
}

function installerManifest(downloadUrl: string): ClientPack {
  return {
    ...manifestWithMod(downloadUrl),
    loader: "neoforge",
    loaderVersion: "21.1.172",
  };
}

const CLIENT_URL = "https://piston-data.mojang.com/v1/client.jar";
const VERSION: VersionResolution = {
  artifacts: [
    {
      kind: "client",
      path: "client.jar",
      url: CLIENT_URL,
      sizeBytes: CLIENT_URL.length,
      sha1: hashOf(CLIENT_URL),
    } satisfies ResolvedArtifact,
  ],
  mainClass: "net.fabricmc.loader.impl.launch.knot.KnotClient",
  classpath: ["client.jar"],
  assetIndexId: "17",
  javaMajor: 21,
  jvmArgs: ["-cp", "${classpath}"],
  gameArgs: ["--username", "${auth_player_name}"],
};

test("runLaunch resolves, downloads, verifies, and spawns", async () => {
  const target = parsePlayUri(
    buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "lo_x" }),
  );
  assert.ok(target);

  const manifest = manifestWithMod("https://cdn.modrinth.com/sodium-0.6.jar");
  const fetcher = new MemoryFetcher({ [manifestUrl(target)]: manifest });
  const files = new MemoryFileStore();
  const spawner = new RecordingSpawner();
  const progress = new CollectingProgress();
  const ports = memoryPorts({
    fetcher,
    versionResolver: new StubVersionResolver(VERSION),
    files,
    spawner,
    progress,
  });

  const handle = await runLaunch(target, ports, {
    identity: { uuid: "u", username: "Steve", accessToken: "t" },
  });

  // Spawned with the resolved loader main class + the ensured JRE.
  assert.equal(spawner.lastSpec?.mainClass, VERSION.mainClass);
  assert.equal(spawner.lastSpec?.javaPath, "/jre/21/bin/java");
  assert.equal(spawner.lastSpec?.gameDir, files.instanceDir());
  assert.deepEqual(spawner.lastSpec?.classpath, [`${files.instanceDir()}/client.jar`]);
  assert.ok(spawner.lastSpec?.gameArgs.includes("Steve"));

  // The client jar + the mod both landed on disk.
  const written = (await files.list()).map((f) => f.path).sort();
  assert.deepEqual(written, ["client.jar", "mods/sodium-0.6.jar"]);

  // The pipeline reported each phase, ending in "done".
  const phases = new Set(progress.events.map((e) => e.phase));
  for (const phase of ["resolve", "plan", "download", "java", "spawn", "done"]) {
    assert.ok(phases.has(phase as never), `missing phase ${phase}`);
  }

  assert.equal(handle.pid, 1);
  assert.equal(await handle.wait(), 0);
});

test("runLaunch threads the classpath separator into the spawned spec", async () => {
  const target = parsePlayUri(
    buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "lo_x" }),
  )!;
  const manifest = manifestWithMod("https://cdn.modrinth.com/sodium-0.6.jar");
  const fetcher = new MemoryFetcher({ [manifestUrl(target)]: manifest });
  const files = new MemoryFileStore();
  const spawner = new RecordingSpawner();
  // Two classpath entries so the separator is visible in the joined `-cp` arg.
  const twoEntryCp: VersionResolution = {
    ...VERSION,
    classpath: ["libraries/a.jar", "client.jar"],
  };
  const ports = memoryPorts({
    fetcher,
    versionResolver: new StubVersionResolver(twoEntryCp),
    files,
    spawner,
  });

  await runLaunch(target, ports, { classpathSeparator: ";" });

  const spec = spawner.lastSpec!;
  const cp = spec.jvmArgs[spec.jvmArgs.indexOf("-cp") + 1];
  const dir = files.instanceDir();
  assert.equal(cp, `${dir}/libraries/a.jar;${dir}/client.jar`);
});

test("runLaunch installs and merges an installer-backed loader profile", async () => {
  const target = parsePlayUri(
    buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "lo_neo" }),
  )!;
  const manifest = installerManifest("https://cdn.modrinth.com/sodium-0.6.jar");
  const fetcher = new MemoryFetcher({ [manifestUrl(target)]: manifest });
  const files = new MemoryFileStore();
  const spawner = new RecordingSpawner();
  const progress = new CollectingProgress();
  const installerUrl =
    "https://maven.neoforged.net/releases/net/neoforged/neoforge/21.1.172/neoforge-21.1.172-installer.jar";
  const loaderInstaller = new StubLoaderInstaller({
    id: "neoforge-21.1.172",
    inheritsFrom: "1.21.4",
    mainClass: "cpw.mods.bootstraplauncher.BootstrapLauncher",
    libraries: [{ name: "cpw.mods:bootstraplauncher:2.0.2" }],
    arguments: { game: ["--launchTarget", "forgeclient"] },
  });
  const ports = memoryPorts({
    fetcher,
    versionResolver: new StubVersionResolver({
      ...VERSION,
      loaderInstaller: {
        loader: "neoforge",
        minecraftVersion: "1.21.4",
        loaderVersion: "21.1.172",
        versionId: "neoforge-21.1.172",
        artifact: {
          kind: "installer",
          path: "installers/neoforge/neoforge-21.1.172-installer.jar",
          url: installerUrl,
          sizeBytes: installerUrl.length,
          sha1: hashOf(installerUrl),
        },
        profilePath: "versions/neoforge-21.1.172/neoforge-21.1.172.json",
      },
    }),
    files,
    spawner,
    progress,
    loaderInstaller,
  });

  await runLaunch(target, ports, { platform: { os: "windows", arch: "x64" } });

  assert.equal(loaderInstaller.installs.length, 1);
  assert.equal(loaderInstaller.installs[0]?.javaPath, "/jre/21/bin/java");
  assert.equal(spawner.lastSpec?.mainClass, "cpw.mods.bootstraplauncher.BootstrapLauncher");
  assert.ok(
    spawner.lastSpec?.classpath.some((p) =>
      p.endsWith("libraries/cpw/mods/bootstraplauncher/2.0.2/bootstraplauncher-2.0.2.jar"),
    ),
  );
  assert.ok(spawner.lastSpec?.gameArgs.includes("forgeclient"));
  assert.ok(progress.events.some((e) => e.phase === "loader"));
});

test("a second run with everything present skips downloads", async () => {
  const target = parsePlayUri(
    buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "lo_x" }),
  )!;
  const manifest = manifestWithMod("https://cdn.modrinth.com/sodium-0.6.jar");
  const fetcher = new MemoryFetcher({ [manifestUrl(target)]: manifest });

  // Pre-seed the instance with the exact artifacts the run will resolve.
  const files = new MemoryFileStore({
    "client.jar": new TextEncoder().encode(CLIENT_URL),
    "mods/sodium-0.6.jar": new TextEncoder().encode(
      "https://cdn.modrinth.com/sodium-0.6.jar",
    ),
  });
  const progress = new CollectingProgress();
  const ports = memoryPorts({
    fetcher,
    versionResolver: new StubVersionResolver(VERSION),
    files,
    progress,
  });

  await runLaunch(target, ports);
  // No download phase events: nothing needed fetching.
  assert.equal(progress.events.some((e) => e.phase === "download"), false);
});

test("an untrusted mod host is rejected before any download", async () => {
  const target = parsePlayUri(
    buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "lo_x" }),
  )!;
  const manifest = manifestWithMod("https://evil.example/sodium.jar");
  const fetcher = new MemoryFetcher({ [manifestUrl(target)]: manifest });
  const ports = memoryPorts({
    fetcher,
    versionResolver: new StubVersionResolver(VERSION),
  });

  await assert.rejects(() => runLaunch(target, ports), /Untrusted or invalid/);
});

test("runLaunch skips an opted-out optional mod (and never the required ones)", async () => {
  const target = parsePlayUri(
    buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "lo_x" }),
  )!;
  const fetcher = new MemoryFetcher({ [manifestUrl(target)]: manifestWithOptionalMod() });
  const files = new MemoryFileStore();
  const ports = memoryPorts({
    fetcher,
    versionResolver: new StubVersionResolver(VERSION),
    files,
  });

  // Opt out of the optional mod by its stable key, and (bogusly) the required
  // one — the required mod must still install.
  await runLaunch(target, ports, { disabledModKeys: ["iris", "p"] });

  const written = (await files.list()).map((f) => f.path).sort();
  assert.deepEqual(written, ["client.jar", "mods/sodium-0.6.jar"]);
});

test("runLaunch prunes a previously-installed optional mod once it's opted out", async () => {
  const target = parsePlayUri(
    buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "lo_x" }),
  )!;
  const fetcher = new MemoryFetcher({ [manifestUrl(target)]: manifestWithOptionalMod() });
  // The optional mod is already on disk from an earlier install.
  const files = new MemoryFileStore({
    "client.jar": new TextEncoder().encode(CLIENT_URL),
    "mods/sodium-0.6.jar": new TextEncoder().encode("https://cdn.modrinth.com/sodium-0.6.jar"),
    "mods/iris-1.7.jar": new TextEncoder().encode("https://cdn.modrinth.com/iris-1.7.jar"),
  });
  const ports = memoryPorts({
    fetcher,
    versionResolver: new StubVersionResolver(VERSION),
    files,
  });

  await runLaunch(target, ports, { disabledModKeys: ["iris"] });

  const written = (await files.list()).map((f) => f.path).sort();
  assert.equal(written.includes("mods/iris-1.7.jar"), false);
});

/** A player-added mod, trust-valid and self-verifying against the fetcher. */
function extraMod(downloadUrl: string, slug: string): ClientModEntry {
  return {
    provider: "modrinth",
    projectId: `p-${slug}`,
    slug,
    title: slug,
    iconUrl: null,
    versionId: `v-${slug}`,
    versionNumber: "1.0",
    fileName: `${slug}.jar`,
    downloadUrl,
    sha1: hashOf(downloadUrl),
    sha512: "deadbeef",
    fileSizeBytes: downloadUrl.length,
    required: true,
    reason: "",
  };
}

test("runLaunch installs a player's added mod alongside the pack", async () => {
  const target = parsePlayUri(
    buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "lo_x" }),
  )!;
  const fetcher = new MemoryFetcher({
    [manifestUrl(target)]: manifestWithMod("https://cdn.modrinth.com/sodium-0.6.jar"),
  });
  const files = new MemoryFileStore();
  const ports = memoryPorts({
    fetcher,
    versionResolver: new StubVersionResolver(VERSION),
    files,
  });

  await runLaunch(target, ports, {
    extraModEntries: [extraMod("https://cdn.modrinth.com/jei-1.0.jar", "jei")],
  });

  const written = (await files.list()).map((f) => f.path).sort();
  assert.deepEqual(written, ["client.jar", "mods/jei.jar", "mods/sodium-0.6.jar"]);
});

test("runLaunch installs a compatible replacement instead of the stale pack file", async () => {
  const target = parsePlayUri(
    buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "lo_x" }),
  )!;
  const oldUrl = "https://cdn.modrinth.com/sodium-0.6.jar";
  const newUrl = "https://cdn.modrinth.com/sodium-0.7+26.2.jar";
  const manifest = manifestWithMod(oldUrl);
  const replacement: ClientModEntry = {
    ...manifest.mods[0]!,
    versionId: "v-compatible",
    versionNumber: "0.7+26.2",
    fileName: "sodium-0.7+26.2.jar",
    downloadUrl: newUrl,
    sha1: hashOf(newUrl),
    fileSizeBytes: newUrl.length,
  };
  const files = new MemoryFileStore();
  const ports = memoryPorts({
    fetcher: new MemoryFetcher({ [manifestUrl(target)]: manifest }),
    versionResolver: new StubVersionResolver(VERSION),
    files,
  });

  await runLaunch(target, ports, { modVersionEntries: [replacement] });

  const written = (await files.list()).map((file) => file.path).sort();
  assert.deepEqual(written, ["client.jar", "mods/sodium-0.7+26.2.jar"]);
});

test("an opted-out pack mod stays off even when a stale extra duplicates it", async () => {
  const target = parsePlayUri(
    buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "lo_x" }),
  )!;
  // The player added iris as an extra; the server has since adopted it as an
  // OPTIONAL pack mod, and the player opted out of that pack mod. The stale
  // extra must dedupe against the full pack (before the opt-out prunes it), or
  // it would sneak back in as a required mod.
  const fetcher = new MemoryFetcher({ [manifestUrl(target)]: manifestWithOptionalMod() });
  const files = new MemoryFileStore();
  const ports = memoryPorts({
    fetcher,
    versionResolver: new StubVersionResolver(VERSION),
    files,
  });

  await runLaunch(target, ports, {
    disabledModKeys: ["iris"],
    extraModEntries: [
      { ...extraMod("https://cdn.modrinth.com/iris-stale.jar", "iris"), projectId: "iris" },
    ],
  });

  const written = (await files.list()).map((f) => f.path).sort();
  assert.deepEqual(written, ["client.jar", "mods/sodium-0.6.jar"]);
});

test("a player's added mod from an untrusted host is rejected before download", async () => {
  const target = parsePlayUri(
    buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "lo_x" }),
  )!;
  const fetcher = new MemoryFetcher({
    [manifestUrl(target)]: manifestWithMod("https://cdn.modrinth.com/sodium-0.6.jar"),
  });
  const ports = memoryPorts({
    fetcher,
    versionResolver: new StubVersionResolver(VERSION),
  });

  await assert.rejects(
    () =>
      runLaunch(target, ports, {
        extraModEntries: [extraMod("https://evil.example/x.jar", "x")],
      }),
    /Untrusted or invalid/,
  );
});

test("mergeExtraMods dedupes against the pack and ignores a vanilla manifest", () => {
  const pack = manifestWithMod("https://cdn.modrinth.com/sodium-0.6.jar");
  // An extra with the pack's own slug must not be added a second time (that's
  // the duplicate the trust validation rejects).
  const dupe = mergeExtraMods(pack, [
    extraMod("https://cdn.modrinth.com/sodium-alt.jar", "sodium"),
  ]);
  assert.equal(dupe.mods.length, 1);
  // A genuinely new extra is appended.
  const added = mergeExtraMods(pack, [extraMod("https://cdn.modrinth.com/jei.jar", "jei")]);
  assert.equal(added.mods.length, 2);
  // Vanilla can't carry mods, so extras are ignored (same reference back).
  const vanilla = { ...pack, loader: "vanilla" as const, loaderVersion: "", mods: [] };
  assert.equal(
    mergeExtraMods(vanilla, [extraMod("https://cdn.modrinth.com/jei.jar", "jei")]),
    vanilla,
  );
});

test("extraModsNotInPack matches engine dedupe before compatibility preflight", () => {
  const pack = manifestWithMod("https://cdn.modrinth.com/sodium-0.6.jar");
  const duplicateKey = { ...extraMod("https://cdn.modrinth.com/a.jar", "other"), projectId: "p" };
  const duplicateSlug = extraMod("https://cdn.modrinth.com/b.jar", "sodium");
  const unique = extraMod("https://cdn.modrinth.com/jei.jar", "jei");
  assert.deepEqual(extraModsNotInPack(pack.mods, [duplicateKey, duplicateSlug, unique]), [unique]);
});

test("applyModVersionEntries replaces only matching pack files and preserves policy", () => {
  const pack = manifestWithOptionalMod();
  const replacement = {
    ...pack.mods[0]!,
    versionId: "v-compatible",
    versionNumber: "0.7.0+26.2",
    fileName: "sodium-0.7.jar",
    downloadUrl: "https://cdn.modrinth.com/sodium-0.7.jar",
    required: false,
    reason: "caller cannot replace this",
  };
  const next = applyModVersionEntries(pack, [replacement]);
  assert.equal(next.mods[0]?.versionId, "v-compatible");
  assert.equal(next.mods[0]?.required, true);
  assert.equal(next.mods[0]?.reason, pack.mods[0]?.reason);
  assert.equal(next.mods[1], pack.mods[1]);
});

test("applyModVersionEntries ignores mods not owned by the pack", () => {
  const pack = manifestWithMod("https://cdn.modrinth.com/sodium-0.6.jar");
  const next = applyModVersionEntries(pack, [
    extraMod("https://cdn.modrinth.com/jei.jar", "jei"),
  ]);
  assert.equal(next, pack);
});

test("a manifest's join address reaches the spawned game args as quick play", async () => {
  const target = parsePlayUri(
    buildPlayUri({ beaconOrigin: "https://play.example", loadoutId: "lo_x" }),
  )!;
  const manifest = {
    ...manifestWithMod("https://cdn.modrinth.com/sodium-0.6.jar"),
    serverAddress: "play.example.com:25570",
  };
  const fetcher = new MemoryFetcher({ [manifestUrl(target)]: manifest });
  const spawner = new RecordingSpawner();
  const ports = memoryPorts({
    fetcher,
    versionResolver: new StubVersionResolver(VERSION),
    spawner,
  });

  await runLaunch(target, ports);

  assert.deepEqual(spawner.lastSpec?.gameArgs.slice(-2), [
    "--quickPlayMultiplayer",
    "play.example.com:25570",
  ]);
});
