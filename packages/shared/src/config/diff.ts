// Structural diff for config plans. Objects are walked key by key so a plan
// names the exact setting that changes; arrays and scalars compare whole,
// because a reordered mod list or a rewritten message is one change to a
// reader, not a list of index shuffles.

export type ConfigChange = {
  /** Dotted path from the section root, e.g. `schedule.hourUtc`. */
  path: string;
  /** Current value; `undefined` when the key does not exist yet. */
  from: unknown;
  /** Desired value; `undefined` when the key is being removed. */
  to: unknown;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Deep equality for JSON-shaped values (key order ignored). */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => jsonEqual(item, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      if (!jsonEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

export function diffValues(from: unknown, to: unknown, path = ""): ConfigChange[] {
  if (jsonEqual(from, to)) return [];
  if (isPlainObject(from) && isPlainObject(to)) {
    const keys = [...new Set([...Object.keys(from), ...Object.keys(to)])].sort();
    return keys.flatMap((key) =>
      diffValues(from[key], to[key], path ? `${path}.${key}` : key),
    );
  }
  return [{ path, from, to }];
}

/** Shallow merge that ignores `undefined`, so a partial spec keeps current values. */
export function mergeDefined<T extends Record<string, unknown>>(
  base: T,
  patch: Partial<T> | undefined,
): T {
  if (!patch) return base;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) out[key] = value;
  }
  return out as T;
}
