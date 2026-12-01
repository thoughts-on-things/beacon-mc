const WORLD_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export function isValidBeaconWorldName(name: string): boolean {
  const value = name.trim();
  if (!WORLD_NAME_PATTERN.test(value)) return false;
  if (value.endsWith("_nether") || value.endsWith("_the_end")) return false;
  return true;
}
