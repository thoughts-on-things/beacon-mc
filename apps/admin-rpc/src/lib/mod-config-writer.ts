import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";

import {
  mergeProperties,
  type LoadoutModConfig,
  type ModConfigFile,
} from "@beacon/shared/mod-config";
import { resolveActiveLoader } from "@beacon/shared/server-loader";
import { selectionFromEnv } from "@beacon/shared/server-mods-service";
import {
  SIMPLE_VOICE_CHAT_PORT,
  SIMPLE_VOICE_CHAT_SLUG,
  VOICE_CHAT_CONFIG_PATH,
  buildVoiceChatServerConfig,
  readVoiceChatSettings,
  voiceChatSettingsToProperties,
} from "@beacon/shared/voice-chat";

// A built-in managed config: a Beacon feature owns this mod's
// integration/networking keys and COMPUTES them from runtime context (env,
// public host) rather than storing them on the loadout. Operator-authored
// config (`loadout.modConfig`) is materialized alongside these by the same
// writer. Simple Voice Chat is the first — generalising its bespoke writer.
type BuiltinContext = {
  env: Record<string, string>;
  modConfig?: LoadoutModConfig;
  publicHost?: string | null;
  publicPort?: number | null;
};

type BuiltinModConfigSpec = {
  // Lower-cased Modrinth slug; the writer only runs it when the slug is in the
  // active set.
  slug: string;
  resolve(ctx: BuiltinContext): ModConfigFile[];
};

const VOICE_CHAT_SPEC: BuiltinModConfigSpec = {
  slug: SIMPLE_VOICE_CHAT_SLUG,
  resolve({ modConfig, publicHost, publicPort }) {
    const config = buildVoiceChatServerConfig({
      port: SIMPLE_VOICE_CHAT_PORT,
      publicHost,
      publicPort,
    });
    const values: Record<string, string> = {
      port: String(config.port),
      bind_address: config.bindAddress,
    };
    // `buildVoiceChatServerConfig` only returns a voice_host when one is needed
    // (a known public host, or a published port that differs from the bound
    // one). When it's empty we omit the key entirely so Simple Voice Chat
    // auto-detects from the Minecraft connection and we never clobber a manual
    // value the operator tuned by hand.
    if (config.voiceHost) values.voice_host = config.voiceHost;
    const settings = readVoiceChatSettings(modConfig);
    if (settings.configured) {
      Object.assign(values, voiceChatSettingsToProperties(settings.settings));
    }
    return [
      {
        slug: SIMPLE_VOICE_CHAT_SLUG,
        path: VOICE_CHAT_CONFIG_PATH,
        format: "properties",
        values,
      },
    ];
  },
};

const BUILTIN_SPECS: readonly BuiltinModConfigSpec[] = [VOICE_CHAT_SPEC];
const BUILTIN_SLUGS = new Set(BUILTIN_SPECS.map((spec) => spec.slug));

// Materialize every managed mod-config file into the server data dir while the
// server is stopped: the built-in feature specs (voice chat, …) for mods in the
// active set, plus the loadout's operator-authored config. Each file is MERGED
// into whatever the mod wrote — the mod's defaults and operator hand-edits
// survive; only the keys Beacon manages are reconciled. Plugins write under
// `data/plugins/<…>`, mods under `data/config/<…>`. No-op on vanilla (no
// plugin/mod surface). Returns the absolute paths written.
export async function writeModConfigFiles(input: {
  dataDir: string;
  env: Record<string, string>;
  modConfig?: LoadoutModConfig;
  publicHost?: string | null;
  publicPort?: number | null;
}): Promise<string[]> {
  const loader = resolveActiveLoader(input.env);
  if (loader.installDir === null) return [];
  const baseDir = loader.installDir === "plugins" ? "plugins" : "config";
  const root = join(input.dataDir, baseDir);

  const present = new Set(
    selectionFromEnv(input.env).entries.map((entry) =>
      entry.slug.toLowerCase(),
    ),
  );

  const files: ModConfigFile[] = [];
  for (const spec of BUILTIN_SPECS) {
    if (!present.has(spec.slug)) continue;
    files.push(
      ...spec.resolve({
        env: input.env,
        modConfig: input.modConfig,
        publicHost: input.publicHost,
        publicPort: input.publicPort,
      }),
    );
  }
  for (const file of input.modConfig ?? []) {
    const slug = file.slug.toLowerCase();
    // Only write config for a mod that's actually in the active set, and never
    // let stored values shadow a feature-owned (built-in) mod.
    if (!present.has(slug) || BUILTIN_SLUGS.has(slug)) continue;
    files.push(file);
  }

  const written: string[] = [];
  for (const file of files) {
    const abs = join(root, ...file.path.split("/"));
    // Defense in depth against a traversal that slipped past validation: never
    // write outside the loader's config base.
    const rel = relative(root, abs);
    if (rel.startsWith("..") || isAbsolute(rel)) continue;
    const existing = await readFile(abs, "utf8").catch(() => null);
    // `properties` is the only format today; add a codec + switch here when the
    // typed editor introduces json/yaml/toml.
    const merged = mergeProperties(existing, file.values);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, merged, "utf8");
    written.push(abs);
  }
  return written;
}
