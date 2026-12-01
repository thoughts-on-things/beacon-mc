export type MinecraftVersionChange =
  | {
      kind: "upgrade" | "same" | "downgrade";
      current: string;
      target: string;
    }
  | {
      kind: "unknown";
      current: string;
      target: string;
      reason: string;
    };

const RELEASE_RE = /^\d+(?:\.\d+){0,3}$/;

export function parseMinecraftReleaseVersion(value: string): number[] | null {
  const trimmed = value.trim();
  if (!RELEASE_RE.test(trimmed)) return null;
  return trimmed.split(".").map((part) => Number(part));
}

export function compareMinecraftReleaseVersions(
  left: string,
  right: string,
): number | null {
  const a = parseMinecraftReleaseVersion(left);
  const b = parseMinecraftReleaseVersion(right);
  if (!a || !b) return null;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av > bv ? 1 : -1;
  }
  return 0;
}

export function classifyMinecraftVersionChange(
  current: string,
  target: string,
): MinecraftVersionChange {
  const currentTrimmed = current.trim();
  const targetTrimmed = target.trim();
  const comparison = compareMinecraftReleaseVersions(
    currentTrimmed,
    targetTrimmed,
  );
  if (comparison === null) {
    return {
      kind: "unknown",
      current: currentTrimmed,
      target: targetTrimmed,
      reason: "non-release version string",
    };
  }
  if (comparison === 0) {
    return { kind: "same", current: currentTrimmed, target: targetTrimmed };
  }
  return {
    kind: comparison > 0 ? "downgrade" : "upgrade",
    current: currentTrimmed,
    target: targetTrimmed,
  };
}
