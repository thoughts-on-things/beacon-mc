import assert from "node:assert/strict";
import { test } from "node:test";

import { MemoryFetcher } from "./testing.js";
import {
  applyInstalledLoaderProfile,
  classpathSeparatorFor,
  createVersionResolver,
  flattenArguments,
  forgeBuildVersion,
  installedLoaderVersionId,
  installerArtifactUrl,
  installerMavenVersion,
  mavenPath,
  parseAssetIndex,
  parseLoaderProfile,
  parseVanillaVersion,
  rulesAllow,
  type Platform,
} from "./version-resolver.js";

const OSX: Platform = { os: "osx", arch: "arm64" };
const WIN: Platform = { os: "windows", arch: "x64" };

test("classpathSeparatorFor is ';' on Windows and ':' elsewhere", () => {
  assert.equal(classpathSeparatorFor("windows"), ";");
  assert.equal(classpathSeparatorFor("osx"), ":");
  assert.equal(classpathSeparatorFor("linux"), ":");
});

/* ── Fixtures (shaped to the real piston-meta / fabric-meta responses) ─── */

const ASSET_INDEX_URL = "https://piston-meta.mojang.com/v1/packages/idx/19.json";
const VERSION_URL = "https://piston-meta.mojang.com/v1/packages/abc/1.21.4.json";
const MANIFEST_URL =
  "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const NEOFORGE_INSTALLER_URL =
  "https://maven.neoforged.net/releases/net/neoforged/neoforge/21.1.172/neoforge-21.1.172-installer.jar";
const FORGE_INSTALLER_URL =
  "https://maven.minecraftforge.net/net/minecraftforge/forge/1.21.4-54.1.0/forge-1.21.4-54.1.0-installer.jar";
const INSTALLER_SHA1 = "s".repeat(40).replaceAll("s", "a");

const mojangVersion = {
  downloads: {
    client: {
      url: "https://piston-data.mojang.com/client.jar",
      sha1: "c".repeat(40),
      size: 28_000_000,
    },
  },
  libraries: [
    // plain (all platforms)
    {
      name: "com.google.code.gson:gson:2.11.0",
      downloads: {
        artifact: {
          path: "com/google/code/gson/gson/2.11.0/gson-2.11.0.jar",
          sha1: "g".repeat(40),
          size: 298_435,
          url: "https://libraries.minecraft.net/com/google/code/gson/gson/2.11.0/gson-2.11.0.jar",
        },
      },
    },
    // osx-only library
    {
      name: "ca.weblite:java-objc-bridge:1.1",
      downloads: {
        artifact: {
          path: "ca/weblite/java-objc-bridge/1.1/java-objc-bridge-1.1.jar",
          sha1: "o".repeat(40),
          size: 1_330_045,
          url: "https://libraries.minecraft.net/ca/weblite/java-objc-bridge/1.1/java-objc-bridge-1.1.jar",
        },
      },
      rules: [{ action: "allow", os: { name: "osx" } }],
    },
    // windows native (separate library, name carries the classifier)
    {
      name: "org.lwjgl:lwjgl:3.3.3:natives-windows",
      downloads: {
        artifact: {
          path: "org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows.jar",
          sha1: "w".repeat(40),
          size: 200_000,
          url: "https://libraries.minecraft.net/org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows.jar",
        },
      },
      rules: [{ action: "allow", os: { name: "windows" } }],
    },
  ],
  assetIndex: { id: "19", url: ASSET_INDEX_URL, sha1: "i".repeat(40), size: 464_617 },
  javaVersion: { majorVersion: 21 },
  mainClass: "net.minecraft.client.main.Main",
  arguments: {
    game: [
      "--username",
      "${auth_player_name}",
      { rules: [{ action: "allow", features: { is_demo_user: true } }], value: "--demo" },
    ],
    jvm: [
      "-Djava.library.path=${natives_directory}",
      { rules: [{ action: "allow", os: { name: "osx" } }], value: ["-XstartOnFirstThread"] },
      "-cp",
      "${classpath}",
    ],
  },
};

const assetIndex = {
  objects: {
    "minecraft/lang/en_us.json": { hash: "a1b2c3", size: 100 },
    // same content as en_us → must de-dupe to one object artifact
    "minecraft/lang/copy.json": { hash: "a1b2c3", size: 100 },
    "icons/icon.png": { hash: "d4e5f6", size: 200 },
  },
};

const fabricProfile = {
  mainClass: "net.fabricmc.loader.impl.launch.knot.KnotClient",
  libraries: [
    { name: "org.ow2.asm:asm:9.7.1", url: "https://maven.fabricmc.net/" },
    {
      name: "net.fabricmc:fabric-loader:0.16.9",
      url: "https://maven.fabricmc.net/",
      sha1: "f".repeat(40),
      size: 1234,
    },
  ],
  arguments: { jvm: ["-DFabricMcEmu= net.minecraft.client.main.Main "] },
};

/* ── rule evaluation ─────────────────────────────────────────────────── */

test("rulesAllow: no rules allows; os rules gate by platform; deny overrides", () => {
  assert.equal(rulesAllow(undefined, OSX), true);
  assert.equal(rulesAllow([{ action: "allow", os: { name: "osx" } }], OSX), true);
  assert.equal(rulesAllow([{ action: "allow", os: { name: "osx" } }], WIN), false);
  // feature-gated rules never match (we enable no optional features)
  assert.equal(
    rulesAllow([{ action: "allow", features: { is_demo_user: true } }], OSX),
    false,
  );
  // last matching rule wins: allow-all then deny-osx → denied on osx
  assert.equal(
    rulesAllow(
      [{ action: "allow" }, { action: "deny", os: { name: "osx" } }],
      OSX,
    ),
    false,
  );
});

test("mavenPath maps coordinates (with and without a classifier)", () => {
  assert.equal(mavenPath("org.ow2.asm:asm:9.7.1"), "org/ow2/asm/asm/9.7.1/asm-9.7.1.jar");
  assert.equal(
    mavenPath("org.lwjgl:lwjgl:3.3.3:natives-windows"),
    "org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows.jar",
  );
});

test("flattenArguments keeps plain + os-matching, drops feature-gated", () => {
  const jvm = mojangVersion.arguments.jvm as never;
  assert.ok(flattenArguments(jvm, OSX).includes("-XstartOnFirstThread"));
  assert.ok(!flattenArguments(jvm, WIN).includes("-XstartOnFirstThread"));
  const game = flattenArguments(mojangVersion.arguments.game as never, OSX);
  assert.ok(game.includes("${auth_player_name}"));
  assert.ok(!game.includes("--demo")); // feature-gated
});

test("flattenArguments drops the 1.20+ feature-gated quick-play template", () => {
  // Load-bearing for auto-join: `buildLaunchSpec` appends its own
  // `--quickPlayMultiplayer`, which is only double-add-safe because the
  // resolver excludes the version JSON's feature-gated template (as shipped
  // in real 1.20+ Mojang JSONs). If feature-flag support is ever added to
  // `ruleMatches`, the join-args injection must move behind it.
  const game = flattenArguments(
    [
      "--username",
      {
        rules: [{ action: "allow", features: { is_quick_play_multiplayer: true } }],
        value: ["--quickPlayMultiplayer", "${quickPlayMultiplayer}"],
      },
    ],
    OSX,
  );
  assert.deepEqual(game, ["--username"]);
});

/* ── vanilla parsing ─────────────────────────────────────────────────── */

test("parseVanillaVersion: classpath, natives, os-filtering", () => {
  const win = parseVanillaVersion(mojangVersion as never, WIN);
  // client jar present and last on the classpath; osx lib excluded on windows
  assert.equal(win.classpath.at(-1), "client.jar");
  assert.ok(win.classpath.includes("libraries/com/google/code/gson/gson/2.11.0/gson-2.11.0.jar"));
  assert.ok(!win.classpath.some((p) => p.includes("java-objc-bridge")));
  // the windows native is extracted (kind "natives") AND on the classpath, so
  // LWJGL 3.4+ (Minecraft 26.x), which loads natives from the jar on the
  // classpath, can find it — while pre-3.4 versions still use the extracted tree.
  const native = win.artifacts.find((a) => a.path.includes("natives-windows"));
  assert.equal(native?.kind, "natives");
  assert.ok(win.classpath.some((p) => p.includes("natives-windows")));
  // client jar stays last on the classpath even with the native added.
  assert.equal(win.classpath.at(-1), "client.jar");
  assert.equal(win.mainClass, "net.minecraft.client.main.Main");
  assert.equal(win.javaMajor, 21);
  assert.equal(win.assetIndexId, "19");

  const osx = parseVanillaVersion(mojangVersion as never, OSX);
  assert.ok(osx.classpath.some((p) => p.includes("java-objc-bridge")));
  assert.ok(!osx.artifacts.some((a) => a.path.includes("natives-windows")));
});

/* ── loader parsing ──────────────────────────────────────────────────── */

test("parseLoaderProfile: maven urls, classpath, mainClass override", () => {
  const res = parseLoaderProfile(fabricProfile as never);
  assert.equal(res.mainClass, "net.fabricmc.loader.impl.launch.knot.KnotClient");
  const asm = res.artifacts.find((a) => a.path.includes("asm-9.7.1"));
  assert.equal(asm?.kind, "loader");
  assert.equal(
    asm?.url,
    "https://maven.fabricmc.net/org/ow2/asm/asm/9.7.1/asm-9.7.1.jar",
  );
  assert.ok(res.classpath.every((p) => p.startsWith("libraries/")));
  assert.ok(res.jvmArgs[0]?.includes("FabricMcEmu"));
});

/* ── asset index ─────────────────────────────────────────────────────── */

test("parseAssetIndex: index file + de-duped content-addressed objects", () => {
  const artifacts = parseAssetIndex(assetIndex, "19", {
    url: ASSET_INDEX_URL,
    sha1: "i".repeat(40),
    size: 464_617,
  });
  assert.ok(artifacts.some((a) => a.path === "assets/indexes/19.json"));
  const objects = artifacts.filter((a) => a.path.startsWith("assets/objects/"));
  assert.equal(objects.length, 2); // a1b2c3 (de-duped) + d4e5f6
  const obj = objects.find((a) => a.path.endsWith("a1b2c3"));
  assert.equal(obj?.path, "assets/objects/a1/a1b2c3");
  assert.equal(obj?.url, "https://resources.download.minecraft.net/a1/a1b2c3");
});

/* ── full resolver over a MemoryFetcher ──────────────────────────────── */

function resolverFetcher(): MemoryFetcher {
  return new MemoryFetcher(
    {
      [MANIFEST_URL]: { versions: [{ id: "1.21.4", url: VERSION_URL }] },
      [VERSION_URL]: mojangVersion,
      [ASSET_INDEX_URL]: assetIndex,
      "https://meta.fabricmc.net/v2/versions/loader/1.21.4/0.16.9/profile/json":
        fabricProfile,
    },
    {
      [`${NEOFORGE_INSTALLER_URL}.sha1`]: INSTALLER_SHA1,
      [`${FORGE_INSTALLER_URL}.sha1`]: INSTALLER_SHA1,
    },
    {
      [NEOFORGE_INSTALLER_URL]: 12_345_678,
      [FORGE_INSTALLER_URL]: 23_456_789,
    },
  );
}

test("createVersionResolver folds vanilla + fabric + assets together", async () => {
  const resolver = createVersionResolver(resolverFetcher(), WIN);
  const res = await resolver.resolve({
    minecraftVersion: "1.21.4",
    loader: "fabric",
    loaderVersion: "0.16.9",
  });

  // loader main class wins
  assert.equal(res.mainClass, "net.fabricmc.loader.impl.launch.knot.KnotClient");
  // classpath: loader libs first, then vanilla libs, then the client jar
  assert.equal(res.classpath[0], "libraries/org/ow2/asm/asm/9.7.1/asm-9.7.1.jar");
  assert.equal(res.classpath.at(-1), "client.jar");
  assert.equal(res.javaMajor, 21);
  assert.equal(res.assetIndexId, "19");
  // artifacts span every kind we resolved
  const kinds = new Set(res.artifacts.map((a) => a.kind));
  for (const k of ["client", "library", "natives", "loader", "asset"]) {
    assert.ok(kinds.has(k as never), `missing artifact kind ${k}`);
  }
  // merged args: vanilla `-cp ${classpath}` + fabric's FabricMcEmu
  assert.ok(res.jvmArgs.includes("${classpath}"));
  assert.ok(res.jvmArgs.some((a) => a.includes("FabricMcEmu")));
  assert.ok(res.gameArgs.includes("${auth_player_name}"));
});

test("createVersionResolver resolves vanilla without a loader profile", async () => {
  // No fabric/quilt meta URL in the fetcher: vanilla must never reach for one.
  const fetcher = new MemoryFetcher({
    [MANIFEST_URL]: { versions: [{ id: "1.21.4", url: VERSION_URL }] },
    [VERSION_URL]: mojangVersion,
    [ASSET_INDEX_URL]: assetIndex,
  });
  const resolver = createVersionResolver(fetcher, WIN);
  const res = await resolver.resolve({
    minecraftVersion: "1.21.4",
    loader: "vanilla",
    loaderVersion: "",
  });

  assert.equal(res.mainClass, "net.minecraft.client.main.Main");
  assert.equal(res.classpath.at(-1), "client.jar");
  assert.equal(res.javaMajor, 21);
  const kinds = new Set(res.artifacts.map((a) => a.kind));
  for (const k of ["client", "library", "natives", "asset"]) {
    assert.ok(kinds.has(k as never), `missing artifact kind ${k}`);
  }
  assert.ok(!kinds.has("loader" as never), "vanilla must add no loader artifacts");
  assert.ok(res.jvmArgs.includes("${classpath}"));
});

test("createVersionResolver rejects an unknown Minecraft version", async () => {
  const resolver = createVersionResolver(resolverFetcher(), WIN);
  await assert.rejects(
    () => resolver.resolve({ minecraftVersion: "9.9.9", loader: "fabric", loaderVersion: "0.16.9" }),
    /Unknown Minecraft version/,
  );
});

test("installer coordinate helpers normalize Forge and NeoForge versions", () => {
  assert.equal(
    installerMavenVersion({
      loader: "neoforge",
      minecraftVersion: "1.21.4",
      loaderVersion: "neoforge-21.1.172",
    }),
    "21.1.172",
  );
  assert.equal(
    installerMavenVersion({
      loader: "forge",
      minecraftVersion: "1.21.4",
      loaderVersion: "1.21.4-forge-54.1.0",
    }),
    "1.21.4-54.1.0",
  );
  assert.equal(forgeBuildVersion("1.21.4", "1.21.4-54.1.0"), "54.1.0");
  assert.equal(
    installedLoaderVersionId({
      loader: "forge",
      minecraftVersion: "1.21.4",
      loaderVersion: "54.1.0",
    }),
    "1.21.4-forge-54.1.0",
  );
  assert.equal(
    installerArtifactUrl({
      loader: "neoforge",
      minecraftVersion: "1.21.4",
      loaderVersion: "21.1.172",
    }),
    NEOFORGE_INSTALLER_URL,
  );
});

test("createVersionResolver resolves NeoForge/Forge as installer-backed loaders", async () => {
  const resolver = createVersionResolver(resolverFetcher(), WIN);
  const neo = await resolver.resolve({
    minecraftVersion: "1.21.4",
    loader: "neoforge",
    loaderVersion: "21.1.172",
  });
  assert.equal(neo.loaderInstaller?.versionId, "neoforge-21.1.172");
  assert.equal(neo.loaderInstaller?.artifact.url, NEOFORGE_INSTALLER_URL);
  assert.equal(neo.loaderInstaller?.artifact.sha1, INSTALLER_SHA1);
  assert.equal(neo.loaderInstaller?.artifact.sizeBytes, 12_345_678);
  assert.ok(neo.artifacts.some((a) => a.kind === "installer"));

  const forge = await resolver.resolve({
    minecraftVersion: "1.21.4",
    loader: "forge",
    loaderVersion: "54.1.0",
  });
  assert.equal(forge.loaderInstaller?.versionId, "1.21.4-forge-54.1.0");
  assert.equal(forge.loaderInstaller?.artifact.url, FORGE_INSTALLER_URL);
  assert.equal(forge.loaderInstaller?.artifact.sizeBytes, 23_456_789);
});

test("applyInstalledLoaderProfile merges generated profile with vanilla metadata", () => {
  const resolved = {
    loadout: { id: "lo", name: "Pack", summary: null },
    minecraft: { version: "1.21.4" },
    versionName: "1.21.4",
    loader: { kind: "neoforge" as const, version: "21.1.172" },
    java: { major: 21 },
    artifacts: [],
    mainClass: "net.minecraft.client.main.Main",
    classpath: ["libraries/vanilla.jar", "client.jar"],
    assetIndexId: "19",
    jvmArgs: ["-cp", "${classpath}"],
    gameArgs: ["--username", "${auth_player_name}"],
    loaderInstaller: {
      loader: "neoforge" as const,
      minecraftVersion: "1.21.4",
      loaderVersion: "21.1.172",
      versionId: "neoforge-21.1.172",
      artifact: {
        kind: "installer" as const,
        path: "installers/neoforge/neoforge-21.1.172-installer.jar",
        url: NEOFORGE_INSTALLER_URL,
        sizeBytes: 0,
        sha1: INSTALLER_SHA1,
      },
      profilePath: "versions/neoforge-21.1.172/neoforge-21.1.172.json",
    },
  };
  const merged = applyInstalledLoaderProfile(
    resolved,
    {
      id: "neoforge-21.1.172",
      inheritsFrom: "1.21.4",
      mainClass: "cpw.mods.bootstraplauncher.BootstrapLauncher",
      libraries: [
        { name: "cpw.mods:bootstraplauncher:2.0.2" },
        { name: "libraries:denied:1", rules: [{ action: "allow", os: { name: "osx" } }] },
        { name: "vanilla:dup:1" },
      ],
      arguments: {
        jvm: [
          "-DlibraryDirectory=${library_directory}",
          "-DignoreList=securejarhandler,asm,client-extra,${version_name}.jar",
        ],
        game: ["--launchTarget", "forgeclient"],
      },
    },
    WIN,
  );
  assert.equal(merged.versionName, "neoforge-21.1.172");
  assert.equal(merged.mainClass, "cpw.mods.bootstraplauncher.BootstrapLauncher");
  assert.equal(
    merged.classpath[0],
    "libraries/cpw/mods/bootstraplauncher/2.0.2/bootstraplauncher-2.0.2.jar",
  );
  assert.ok(!merged.classpath.some((p) => p.includes("denied")));
  assert.ok(merged.jvmArgs.includes("-DlibraryDirectory=${library_directory}"));
  // The crash fix: our vanilla jar is `client.jar`, not the vanilla launcher's
  // `${version_name}.jar`, so the ignore list the profile ships would NOT
  // exclude it from BootstrapLauncher's module layer — the merged args must
  // carry our jar name or modern Forge/NeoForge dies at boot.
  assert.ok(
    merged.jvmArgs.includes(
      "-DignoreList=securejarhandler,asm,client-extra,${version_name}.jar,client.jar",
    ),
  );
  assert.ok(merged.gameArgs.includes("--launchTarget"));
});
