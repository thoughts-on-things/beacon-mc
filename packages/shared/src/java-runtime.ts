// Java runtime selection for the Minecraft container.
//
// itzg/minecraft-server bakes the JRE into the image *tag* (java8, java17,
// java21, java25, with optional variant suffixes like -alpine). There is no
// JAVA_VERSION env var the entrypoint honours: the only lever is which image
// tag the container runs. Beacon's recreate flow otherwise copies the running
// container's image verbatim, so a loadout that switches loader+version can
// land on a JRE the new build can't run. The failure that motivated this
// module was NeoForge 1.21.1 (needs Java 21) booting on a java25 image, where
// the modular launcher couldn't resolve `cpw.mods.bootstraplauncher` and the
// server never came up.
//
// This module turns (Minecraft version, loader) into the image tag that
// *should* run, and lets an explicit override pin it. Dependency-free (imports
// only the other pure shared helpers) so both the server-side recreate handler
// and the browser settings form can use it.

import {
  compareMinecraftReleaseVersions,
  parseMinecraftReleaseVersion,
} from "./minecraft-version.js";
import type { LoaderKind } from "./server-loader.js";

// The managed-env key that carries the optional Java/image override. It is a
// Beacon-internal pseudo-key, NOT an itzg env var: it rides the managed-env +
// loadout machinery (persistence, loadout serialisation, the settings form)
// but is stripped from the container's Config.Env before create (see
// `isBeaconInternalEnvKey`). The BEACON_ prefix is the strip marker and dodges
// any future itzg JAVA_VERSION key.
export const SERVER_JAVA_OVERRIDE_ENV_KEY = "BEACON_JAVA_VERSION";

// Prefix for every managed-env key Beacon interprets itself and must keep out
// of the container env. Matched by prefix so future internal keys are covered
// by the one strip point in the recreate payload builder.
export const BEACON_INTERNAL_ENV_PREFIX = "BEACON_";

export function isBeaconInternalEnvKey(key: string): boolean {
  return key.toUpperCase().startsWith(BEACON_INTERNAL_ENV_PREFIX);
}

// Minecraft Java Edition's required JRE major, by release version. Cutoffs are
// Mojang's minimums, as each release's launcher metadata declares them
// (`javaVersion.majorVersion`; see also minecraft.wiki/w/Server/Requirements):
//   < 1.17            -> Java 8
//   1.17 .. 1.17.x    -> Java 16
//   1.18 .. 1.20.4    -> Java 17
//   1.20.5 .. 1.21.x  -> Java 21
//   26 .. 26.x        -> Java 25 (year-based versions; verified 26.1 – 26.3)
//
// Returns null for snapshots, unparseable strings, the range Mojang skipped
// when it moved to year-based versions (1.22 .. 25.x never shipped), and
// ANYTHING at or above the next unverified band (>= 27). Null means "we don't
// know, keep the current image": that is what stops a forward version like
// 27.1 from being silently rewritten down to java25 on an unrelated recreate.
// New top bands must be added explicitly as they're validated against the
// itzg/Mojang matrix; never make the top band open-ended.
export function requiredJavaMajor(mcVersion: string): number | null {
  if (parseMinecraftReleaseVersion(mcVersion) === null) return null;
  const cmp = (bound: string): number =>
    compareMinecraftReleaseVersions(mcVersion, bound) ?? Number.NaN;
  const lt = (bound: string): boolean => cmp(bound) < 0;
  if (lt("1.17")) return 8;
  if (lt("1.18")) return 16;
  if (lt("1.20.5")) return 17;
  if (lt("1.22")) return 21;
  if (cmp("26") >= 0 && lt("27")) return 25;
  return null;
}

export type ImageRef = { name: string; tag: string };

// Splits "registry/repo:tag" into name + tag. A ':' only counts as the tag
// separator when it sits after the last '/', so a registry port
// (registry:5000/repo) isn't mistaken for a tag. No tag -> "latest".
export function parseImageRef(image: string): ImageRef | null {
  const trimmed = image.trim();
  if (!trimmed) return null;
  const lastSlash = trimmed.lastIndexOf("/");
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon > lastSlash) {
    return {
      name: trimmed.slice(0, lastColon),
      tag: trimmed.slice(lastColon + 1),
    };
  }
  return { name: trimmed, tag: "latest" };
}

// Matches an itzg-style JRE tag: java21, java21-alpine, java8-jdk, ...
const JAVA_TAG_RE = /^java(\d+)(-.*)?$/;

// The Java major encoded in an itzg-style tag, or null when the tag isn't of
// that form (e.g. :latest, :stable, a version pin).
export function javaMajorFromTag(tag: string): number | null {
  const m = JAVA_TAG_RE.exec(tag);
  return m ? Number(m[1]) : null;
}

// Rewrites the java major of an itzg-style image tag, preserving registry,
// repo, and any variant suffix (-alpine, -jdk, ...). Returns null when the
// current tag isn't a javaNN form and so can't be safely rewritten: the caller
// keeps the current image rather than guessing a tag that may not exist.
export function applyJavaMajor(image: string, major: number): string | null {
  const ref = parseImageRef(image);
  if (!ref) return null;
  const m = JAVA_TAG_RE.exec(ref.tag);
  if (!m) return null;
  const suffix = m[2] ?? "";
  return `${ref.name}:java${major}${suffix}`;
}

export type JavaOverride =
  | { kind: "major"; major: number }
  | { kind: "image"; image: string };

// Parses the BEACON_JAVA_VERSION value. Two accepted forms:
//   - a bare Java major ("21") -> rewrite the current image's tag to it
//   - a full image reference (contains '/' or ':') -> use verbatim, the escape
//     hatch for custom registries/variants or non-javaNN base tags
// Returns null for anything else, so validation can reject it.
export function parseJavaOverride(value: string): JavaOverride | null {
  const v = value.trim();
  if (!v) return null;
  if (/^\d{1,2}$/.test(v)) {
    const major = Number(v);
    if (major >= 8 && major <= 99) return { kind: "major", major };
    return null;
  }
  if (v.includes("/") || v.includes(":")) return { kind: "image", image: v };
  return null;
}

export function isValidJavaOverride(value: string): boolean {
  return value.trim() === "" || parseJavaOverride(value) !== null;
}

export type ResolveServerImageInput = {
  // The image the container is running now (its Config.Image). The base whose
  // tag we rewrite, and the value returned unchanged when nothing applies.
  currentImage: string;
  // The Minecraft version the container will run after the recreate.
  mcVersion: string | undefined;
  // The loader kind it will run. Modded loaders (Forge/NeoForge) break on a
  // too-NEW JRE, so they're pinned to the exact required major; plugin/vanilla
  // run fine on newer Java, so we only ever bump those UP to the minimum.
  loaderKind: LoaderKind | undefined;
  // Raw BEACON_JAVA_VERSION value, if set. Wins over derivation.
  override?: string;
};

export type ResolvedServerImage = {
  image: string;
  changed: boolean;
  // Human-readable explanation for the operation log.
  reason: string;
};

// Resolves the image the recreate should run. Resolution order: explicit
// override -> derived-from-version -> keep current. The derive path is
// deliberately conservative about *changing* a working image: it only bumps
// plugin/vanilla servers up when their Java is too old, and only rewrites
// modded servers (which are picky about an exact JRE) when the major differs.
// That keeps unrelated recreates (a memory tweak on a Paper server already on
// a newer-than-required JRE) from gratuitously swapping the image.
export function resolveServerImage(
  input: ResolveServerImageInput,
): ResolvedServerImage {
  const current = input.currentImage;
  const keep = (reason: string): ResolvedServerImage => ({
    image: current,
    changed: false,
    reason,
  });

  // 1. A full-image override is used verbatim.
  const override = input.override ? parseJavaOverride(input.override) : null;
  if (override?.kind === "image") {
    return {
      image: override.image,
      changed: override.image !== current,
      reason: `pinned by ${SERVER_JAVA_OVERRIDE_ENV_KEY} to ${override.image}`,
    };
  }

  // 2. Decide the target Java major: override major, else derived from version.
  let targetMajor: number | null = null;
  let basis = "";
  if (override?.kind === "major") {
    targetMajor = override.major;
    basis = `Java ${override.major} (set via ${SERVER_JAVA_OVERRIDE_ENV_KEY})`;
  } else if (input.mcVersion) {
    targetMajor = requiredJavaMajor(input.mcVersion);
    basis = `Java ${targetMajor} for Minecraft ${input.mcVersion}`;
  }
  if (targetMajor === null) {
    return keep("no Java mapping for this version; keeping current image");
  }

  // 3. Compare against the current image's Java and the loader's tolerance.
  const currentMajor = javaMajorFromTag(parseImageRef(current)?.tag ?? "");
  if (currentMajor === null) {
    // Base tag isn't a javaNN form (e.g. :latest): can't compare or rewrite.
    return keep(
      `current image tag isn't a javaNN tag; set ${SERVER_JAVA_OVERRIDE_ENV_KEY} to a full image reference to pin the runtime`,
    );
  }

  // Modded loaders and an explicit major both want an *exact* match; for
  // plugin/vanilla, newer Java is fine, so only an older-than-required JRE
  // forces a change.
  const exact = override?.kind === "major" || input.loaderKind === "mod";
  const needChange = exact
    ? currentMajor !== targetMajor
    : currentMajor < targetMajor;
  if (!needChange) {
    return keep(`current image already on Java ${currentMajor}`);
  }

  const rewritten = applyJavaMajor(current, targetMajor);
  if (!rewritten || rewritten === current) {
    return keep(`could not rewrite ${current} to Java ${targetMajor}`);
  }
  return { image: rewritten, changed: true, reason: basis };
}

// ---------------------------------------------------------------------------
// Self-heal: recover a recreate that booted onto the wrong JRE.
//
// resolveServerImage() derives the runtime from (version, loader) up front, but
// requiredJavaMajor()'s table is deliberately closed above the verified band
// (null for >= 27), so a forward Minecraft release keeps whatever JRE the
// previous container ran. When that JRE is too old the server refuses to boot —
// and itzg/the JVM say so in a structured way. These helpers read that signal
// back out of the boot log so the recreate can retry on the right image instead
// of blindly rolling back. Pure + dependency-free like the rest of the module.

// itzg/Mojang print this when the runtime is too old, naming the floor:
//   "Minecraft 26.1 and newer requires running the server with Java 25 or above"
const REQUIRES_JAVA_RE =
  /\b(?:requires?|needs?)\b[^\n]*?\bJava\s+(\d{1,2})\s+or\s+(?:above|newer|higher|later)/i;

// The JVM's own error when handed classes newer than it understands:
//   "... class file version 69.0 ... only recognizes class file versions up to 65.0"
// Class-file major 65 = Java 21, 69 = Java 25 (java major = classfile - 44). The
// FIRST match is the version the classes need, i.e. the Java major to move up to.
const CLASS_FILE_VERSION_RE = /\bclass file version\s+(\d{2,3})(?:\.\d+)?/i;
const CLASS_FILE_VERSION_BASE = 44;

const isPlausibleJavaMajor = (major: number): boolean =>
  Number.isInteger(major) && major >= 8 && major <= 99;

// Reads a container boot-log tail for a structured signal that the server needs
// a NEWER Java than it got, returning the required major. Returns null when no
// such signal is present — including the modded "too-new JRE" launcher failures
// (e.g. NeoForge can't resolve cpw.mods.bootstraplauncher), which never state a
// required major and so can't be self-healed from logs alone.
export function detectRequiredJavaFromLog(logTail: string): number | null {
  if (!logTail) return null;
  const explicit = REQUIRES_JAVA_RE.exec(logTail);
  if (explicit) {
    const major = Number(explicit[1]);
    if (isPlausibleJavaMajor(major)) return major;
  }
  const classFile = CLASS_FILE_VERSION_RE.exec(logTail);
  if (classFile) {
    const major = Number(classFile[1]) - CLASS_FILE_VERSION_BASE;
    if (isPlausibleJavaMajor(major)) return major;
  }
  return null;
}

export type JavaSelfHeal = { image: string; major: number; reason: string };

// Given a failed boot's log tail and the image that produced it, decide whether
// the failure is a fixable Java-version mismatch and, if so, the image to retry
// on. Fires only when (a) the log names a required Java major and (b) the
// current image is a javaNN tag we can rewrite to it (so a :latest or custom
// pin is left alone — we won't guess a tag that may not exist). Idempotent: it
// returns null when the image is already on the required major, so a second
// failure on the healed image can't drive a retry loop.
export function planJavaSelfHeal(
  logTail: string,
  currentImage: string,
): JavaSelfHeal | null {
  const required = detectRequiredJavaFromLog(logTail);
  if (required === null) return null;
  const currentMajor = javaMajorFromTag(parseImageRef(currentImage)?.tag ?? "");
  if (currentMajor === required) return null;
  const image = applyJavaMajor(currentImage, required);
  if (!image || image === currentImage) return null;
  return {
    image,
    major: required,
    reason: `boot log shows Minecraft needs Java ${required}, but the image is Java ${
      currentMajor ?? "unknown"
    }`,
  };
}
