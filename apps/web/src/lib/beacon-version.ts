/**
 * A human-friendly label for the image tag that started this Beacon.
 *
 * `BEACON_VERSION` comes from the project's `.env` and reaches both web and
 * admin-rpc. It is deliberately runtime configuration: the Docker build
 * excludes the root package version so a release-number-only bump can reuse
 * the existing web build cache.
 */
export function beaconVersionLabel(value = process.env.BEACON_VERSION): string {
  const version = value?.trim().replace(/^v/i, "") ?? "";
  if (!version || version === "local") return "local build";
  if (version === "latest") return "latest";
  return `v${version}`;
}
