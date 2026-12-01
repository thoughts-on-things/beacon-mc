// Image hygiene for upgrades. Nothing in Beacon ever pruned images, so every
// release stranded the previous web/admin-rpc/atlas images plus one CLI helper
// image — until the VPS disk filled and dockerd started failing in ways that
// read as "the host crashed". After a successful upgrade we delete superseded
// BEACON images only (never upstream minecraft/tailscale/caddy), keeping the
// current and previous releases so a rollback never has to re-download.

import { firstLine, run, type CommandResult } from "./exec.js";
import { normalizeVersion } from "./version.js";

export type PruneRunner = (
  command: string,
  args: string[],
  opts: { quiet?: boolean; timeoutMs?: number },
) => Promise<CommandResult>;

// The registry host defaults to registry.beacon-mc.io (Beacon's own registry);
// BEACON_IMAGE_REGISTRY flips it (e.g. back to ghcr.io) so prune reaps images
// from whichever registry the stack actually pulled from. Keep this host in
// lockstep with the compose files' default and BEACON_CLI_IMAGE_REPO, or
// superseded images at the other registry never get cleaned up.
const DEFAULT_REGISTRY = "registry.beacon-mc.io";
// The pre-cutover registry. When no explicit override is set, prune also sweeps
// this so a host upgraded across the GHCR→registry cutover doesn't strand its old
// ghcr.io/<repo>/* image pile — the one upgrade where low-disk hosts most need it.
const LEGACY_REGISTRY = "ghcr.io";
const IMAGE_REPO_PATH = "thoughts-on-things/beacon";
const LIST_TIMEOUT_MS = 30_000;
const REMOVE_TIMEOUT_MS = 60_000;

/** Registry namespace that holds the Beacon service + CLI images. An explicit
 *  BEACON_IMAGE_REPO_PREFIX wins; otherwise it's `<registry>/<repo-path>` with
 *  the host from BEACON_IMAGE_REGISTRY (default registry.beacon-mc.io). */
export function beaconImageRepoPrefix(
  env: Partial<Record<string, string>> = process.env,
): string {
  const explicit = env.BEACON_IMAGE_REPO_PREFIX?.trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  const registry =
    env.BEACON_IMAGE_REGISTRY?.trim().replace(/\/+$/, "") || DEFAULT_REGISTRY;
  return `${registry}/${IMAGE_REPO_PATH}`;
}

/**
 * The registry namespaces prune should sweep. Normally just the resolved prefix;
 * but when the host uses the default registry with no override, also include the
 * legacy `ghcr.io` prefix so a cutover upgrade reaps the old GHCR images it no
 * longer pulls. An explicit BEACON_IMAGE_REGISTRY / BEACON_IMAGE_REPO_PREFIX
 * means the operator chose a registry — respect it and leave the other alone.
 */
export function beaconImagePrunePrefixes(
  env: Partial<Record<string, string>> = process.env,
): string[] {
  const primary = beaconImageRepoPrefix(env);
  const explicit =
    env.BEACON_IMAGE_REPO_PREFIX?.trim() || env.BEACON_IMAGE_REGISTRY?.trim();
  if (explicit) return [primary];
  const legacy = `${LEGACY_REGISTRY}/${IMAGE_REPO_PATH}`;
  return primary === legacy ? [primary] : [primary, legacy];
}

/**
 * Pure: which image refs to remove. Keeps every tag in `keepVersions`
 * (v-prefix-insensitive), the moving `latest` tag (a tracking install may
 * point at it), and anything outside the Beacon namespace. Untagged
 * (`<none>`) entries are left for `docker image prune` — removing by digest
 * is riskier than the disk they hold.
 */
export function planImagePrune(
  images: readonly string[],
  opts: { prefix: string; keepVersions: readonly string[] },
): string[] {
  const keep = new Set(
    opts.keepVersions.map((v) => normalizeVersion(v)).filter(Boolean),
  );
  keep.add("latest");
  return images.filter((ref) => {
    const split = splitImageRef(ref);
    if (!split) return false;
    if (!split.repo.startsWith(`${opts.prefix}/`)) return false;
    if (split.tag === "<none>") return false;
    return !keep.has(normalizeVersion(split.tag));
  });
}

function splitImageRef(ref: string): { repo: string; tag: string } | null {
  const trimmed = ref.trim();
  const colon = trimmed.lastIndexOf(":");
  // A colon before the last slash is a registry port, not a tag separator.
  if (colon === -1 || colon < trimmed.lastIndexOf("/")) return null;
  const repo = trimmed.slice(0, colon);
  const tag = trimmed.slice(colon + 1);
  if (!repo || !tag) return null;
  return { repo, tag };
}

export type PruneResult = {
  removed: string[];
  /** Refs that could not be removed (typically: image still in use). */
  skipped: string[];
  error: string | null;
};

/**
 * Remove superseded Beacon images. Best-effort by design: an in-use image
 * (rmi fails) is skipped, a docker failure reports an error — neither may
 * ever fail the upgrade that just succeeded.
 */
export async function pruneBeaconImages(opts: {
  keepVersions: readonly string[];
  runner?: PruneRunner;
  env?: Partial<Record<string, string>>;
}): Promise<PruneResult> {
  const runner = opts.runner ?? run;
  const prefixes = beaconImagePrunePrefixes(opts.env);

  const targets: string[] = [];
  for (const prefix of prefixes) {
    const list = await runner(
      "docker",
      [
        "images",
        "--format",
        "{{.Repository}}:{{.Tag}}",
        "--filter",
        `reference=${prefix}/*`,
      ],
      { quiet: true, timeoutMs: LIST_TIMEOUT_MS },
    );
    if (list.code !== 0) {
      return {
        removed: [],
        skipped: [],
        error: firstLine(list.stderr || list.stdout) || "docker images failed",
      };
    }
    const images = list.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    targets.push(
      ...planImagePrune(images, { prefix, keepVersions: opts.keepVersions }),
    );
  }

  // De-dupe defensively; the default and legacy prefixes never overlap today.
  const unique = [...new Set(targets)];

  const removed: string[] = [];
  const skipped: string[] = [];
  for (const ref of unique) {
    const rm = await runner("docker", ["rmi", ref], {
      quiet: true,
      timeoutMs: REMOVE_TIMEOUT_MS,
    });
    (rm.code === 0 ? removed : skipped).push(ref);
  }
  return { removed, skipped, error: null };
}
