# Self-upgrade: stability + multi-beacon rework

Status: IMPLEMENTED (single PR, 2026-06-10) — see "Implementation notes" at the
bottom for where the final code deviates from the proposal.
Date: 2026-06-10

Two operator-facing problems with the web-triggered self-upgrade:

1. **It is flaky, and a failed run can take the whole VPS down** hard enough to
   need a reboot from the provider console.
2. **Multi-beacon hosts are undefined territory**: it is unclear what a web
   upgrade on one beacon does to the others, to the shared host CLI, and to the
   shared ingress — and nothing stops two upgrades from running at once.

Three hardening passes (#150, #190, #247) fixed real bugs (reconnect, root-owned
CLI files, ingress mutation from the helper) but all stayed inside the existing
shape. This doc inventories the remaining failure modes — each verified in the
current code — and proposes the rework.

## How it works today (recap)

- Web Apply → `system.applyUpgrade` (apps/admin-rpc/src/verbs/system.ts) →
  `spawnUpgrade` (apps/admin-rpc/src/lib/upgrade.ts) pulls the CLI image
  `ghcr.io/.../cli:<target>`, then runs a detached one-shot helper container
  named `<project>-upgrade-helper` with the project dir, the spawner's web-data
  volume, and the docker socket mounted. `AutoRemove: true`, `Labels: {}`.
- The helper runs `beacon upgrade <target> --yes --dir <projectDir>` →
  `upgradeOne` (packages/cli/src/cli.ts): write `BEACON_VERSION`, sync compose
  templates (snapshot first), `deployBeacon` (pull → recreate → health gate),
  roll back on failure, then `updateHostCli` copies the image's `/app` tree over
  the host CLI install.
- Progress + cross-process lock = `/data/upgrade-status.json`
  (packages/shared/src/upgrade-status.ts): 30s heartbeat, 5-min staleness, the
  per-beacon operations executor refuses lifecycle ops while "active".
- Terminal `beacon upgrade` (no `--dir`) self-updates the host CLI once, then
  re-execs and upgrades every registered beacon sequentially.

## Failure-mode inventory

### Class 1 — host resource exhaustion (the VPS crash)

**F1. The upgrade is a resource storm on a host that is already at its commit
ceiling, with zero guards.** During `deployBeacon`:

- `docker compose pull` pulls **every service in parallel** (deploy.ts:88 has no
  service filter, compose's default parallelism is effectively unbounded) —
  including `minecraft`, `tailscale`, `caddy`. dockerd decompresses layers on
  the host: a multi-hundred-MB CPU/RAM/IO spike outside any cgroup limit.
- Recreates boot new processes (Next.js, admin-rpc Node + potential Vantage
  JVM) while the old MC JVM keeps its fully-committed `Xms=Xmx` heap (itzg sets
  both — the heap is committed even when idle).
- `waitForReady` polls every **5s**, and each tick spawns ~6 processes:
  `docker compose ps` plus **three `docker compose exec … node -e` probes**
  (status.ts:139-153). Each compose invocation is a Go process parsing the
  project; each exec starts a fresh Node *inside* a mem-limited container —
  the web container has a 512m limit, so the probe itself can push it over and
  OOM the thing it is probing.
- The helper container has **no memory/CPU limit** (upgrade.ts payload sets only
  `AutoRemove` + `Binds`).
- On a failed health gate, **rollback repeats the entire pull + recreate under
  the same pressure that just failed the upgrade**.

The only memory check is preflight's `beaconFootprintMiB(env) <= os.totalmem()`
(deploy.ts:191-199) — *configured limits of this one beacon* vs *total* RAM. It
ignores actual usage, ignores sibling beacons, and ignores everything dockerd
needs during the upgrade itself. Typical VPSes have no swap: overcommit lands in
the OOM killer / direct-reclaim livelock. If the killer picks dockerd, every
container dies; if it picks the MC JVM, `restart: unless-stopped` immediately
re-commits the heap and the host thrashes in a loop. Both present as "VPS
frozen, hard reboot" — exactly the report.

**F2. Multi-beacon overcommit is checked nowhere on the web path.**
`fleetMemoryWarning` exists but only runs on terminal `beacon up` without
`--dir` — and it only warns. A web upgrade on a host with N beacons considers
only its own footprint. Combined with F4 (no host-wide lock), two beacons can
run this storm simultaneously.

**F3. Unbounded disk growth → eventual dockerd misbehavior.** There is no
`docker image prune` (or any disk check) anywhere in the CLI or admin-rpc. Every
release strands the previous `web`/`admin-rpc`/`atlas` images plus one
`cli:<target>` helper image (~node + docker CLI + compose). After a handful of
releases a 25–40 GB VPS disk fills; dockerd on a full disk fails pulls midway,
wedges container starts, and crash-looping services spam logs — another
"unrecoverable without SSH" end state.

### Class 2 — locking and concurrency (the flakiness)

**F4. The lock is per-beacon; the host has none.** The status file lives in the
*spawning beacon's* web-data volume; the helper name is `<project>-upgrade-helper`
(per-project). Nothing serializes: web upgrade on beacon A vs web upgrade on
beacon B; web upgrade vs terminal `beacon upgrade` (fleet); web upgrade vs
`beacon restart`. Consequences beyond the resource storm:

- **Concurrent `updateHostCli` corrupts the host CLI install.** The staging dir
  is `.beacon-cli-next-<pid>` (self-update.ts:223) and the helper's entrypoint
  `exec`s node as PID 1 — so two helpers use the *same* staging path. One
  helper's `rmSync(stagingPath)` / `emptyDirectoryExcept` interleaves with the
  other's rename loop: the host `beacon` binary tree ends up half-copied.
  Recovering requires `curl | sh` over SSH.
- Two composes mutating the same daemon + the same `.env`/templates → undefined
  intermediate states.

**F5. `applyUpgrade` has a minutes-wide double-submission window.** The
"starting" status is written only *after* the helper-image pull
(upgrade.ts:119 pull → :188 write). During a slow pull a second `applyUpgrade`
(second tab, second admin, impatient reload) passes the `view.active` check,
**force-removes the first helper** (`docker.remove(helperName, {force:true})`,
upgrade.ts:128) — possibly mid-upgrade — and spawns its own.

**F6. The heartbeat proves the process is alive, not that it progresses.** The
30s heartbeat is a bare `setInterval` (cli upgrade-status.ts:87). No child
process has a timeout (exec.ts `run` has none; admin-rpc's `docker.pull` has
none). A wedged `docker compose pull` (network stall, GHCR throttle) holds the
lock **forever**: the UI shows "Pulling…" indefinitely, lifecycle ops are
refused (operations-executor.ts:177-183), there is no cancel path. The 5-min
staleness only releases the lock if the helper *dies*. Recovery: SSH +
`docker rm -f`.

### Class 3 — observability (why it feels random)

**F7. `AutoRemove: true` destroys the evidence.** When the helper fails or is
OOM-killed, its container — and therefore its logs — vanish. The status file
gets at best a one-line error, at worst goes stale silently. Three rounds of
fixes have been aimed by reproduction-guessing because failed runs leave
nothing to read.

**F8. Health = exec probes, not container healthchecks.** The compose templates
already define healthchecks, but the gate spawns `node -e` execs (see F1). A
transient probe failure is indistinguishable from a real one, and the probe can
*cause* the failure it reports.

### Class 4 — correctness warts (multi-beacon skew)

**F9. `compose pull` refreshes mutable upstream tags mid-upgrade.** `MC_IMAGE`
is pinned to tags like `itzg/minecraft-server:java25` — but itzg republishes
those tags. A Beacon upgrade can therefore pull a new MC image and, on a
*pristine* (never-loadout-applied, unlabeled) install, the plain `up -d`
recreates the MC container → players kicked by a "web app update". Same for
`caddy:2-alpine` / `tailscale:stable`.

**F10. Template sync breaks lockstep on skewed hosts.** After beacon A's web
upgrade bumps the host CLI to 0.42, `beacon restart --dir B` (B pinned 0.40)
unconditionally re-renders 0.42 templates (cli.ts:864) against B's 0.40 images
— precisely the drift the lockstep model exists to prevent.

**F11. Host CLI is last-writer-wins, including downgrades.** `updateHostCli`
copies unconditionally; upgrading beacon B to a *older-than-CLI* release
downgrades the shared binary out from under beacon A.

**F12. Helper skips shared-ingress sync by design (#247)** — correct for safety,
but a release that *requires* an ingress change now silently defers it until
some future host-CLI deploy, with nothing surfaced.

## Design principles for the rework

1. **One writer per host.** Exactly one upgrade may mutate a host at a time —
   across beacons, across web/terminal entry points.
2. **Refuse early instead of failing late.** A clear "not enough free
   memory/disk" error in the UI beats a 50% chance of freezing the VPS.
3. **Every phase has a deadline.** No state may require SSH to exit.
4. **Evidence survives failure.** A failed upgrade must leave logs the UI can
   show.
5. **An upgrade touches only Beacon's own images/services.** Never the MC
   server as a side effect.
6. **Multi-beacon is an explicit, visible state** — not an accident the
   operator discovers.

## Proposed changes

### Phase 1 — stability (no model change)

**P1. Host-global mutex = a fixed-name helper container.**
Rename the helper to a host-global constant `beacon-upgrade-helper` and treat
`docker create` name-conflict as "lock held". Label it
(`sh.beacon.upgrade=true`, initiating project, target, startedAt). Because
every admin-rpc has the socket, *every* beacon's dashboard and executor can see
a host upgrade is running (fixes cross-volume invisibility), and the terminal
CLI checks the same lock before fleet operations. Never `remove --force` a
*running* helper; only reap exited ones.

**P2. Close the TOCTOU.** Write the `starting` status *before* pulling the
helper image (new message: "Fetching upgrade helper…"), and re-check + create
the lock container first. Double-submission then fails cleanly with "already in
progress".

**P3. Deadlines everywhere.** `run()` gains an optional timeout; per-phase caps
(helper-image pull ~5 min, compose pull ~10, recreate ~5, health 5, whole run
~25) end in a terminal `failed` status + rollback attempt. admin-rpc's
`docker.pull` gets a timeout too. The UI gets a "Cancel / force-unlock" action
for a helper that is past deadline (admin-rpc force-removes the lock container
— safe now that phases are bounded).

**P4. Selective, serialized pulls.** `compose pull web admin-rpc atlas` (the
release-overlay services only — derive from the overlay rather than hardcode),
with `COMPOSE_PARALLEL_LIMIT=1..2`. Upstream images (minecraft/tailscale/caddy)
are never touched by an upgrade (fixes F9 and removes most of the pull weight).

**P5. Resource gates before mutation.** Helper checks host `MemAvailable`
(/proc/meminfo) and free disk on the docker root (`docker info` → `DockerRootDir`,
statvfs via a tiny bind or `docker system df`) against floors
(default ~1 GiB RAM, ~4 GB disk; env-overridable). Below floor → refuse with an
actionable message *before* anything is written. The admin-rpc verb runs the
same check pre-spawn so the UI can show it instantly.

**P6. Constrain the helper.** `HostConfig.Memory` ≈ 512 MiB + modest CPU shares.

**P7. Cheaper health gate.** Poll `compose ps` Health (the healthchecks already
exist) at 10s; run the three exec probes once, at the end, as final
confirmation only.

**P8. Keep the evidence.** Drop `AutoRemove`; helper tees its output to
`/data/upgrade-logs/<target>-<startedAt>.log` (keep last ~5). On failure the
Updates page shows the log tail (admin-rpc can also read container logs over
the socket). The next spawn reaps the exited container.

**P9. Disk hygiene.** After a successful upgrade, prune superseded
`ghcr.io/.../beacon/{web,admin-rpc,atlas,cli}` images, keeping current +
previous (fast rollback). Surface docker disk usage on the Updates page.

### Phase 2 — multi-beacon model

**Recommended: per-beacon upgrades + explicit fleet visibility.** A web upgrade
keeps its blast radius = this beacon (matches the dashboard mental model; no
surprise restarts of someone else's server). Add:

- **Fleet panel on /admin/updates**: admin-rpc discovers sibling beacons via
  the socket (compose project labels on containers). Show each sibling's
  version + "managed from its own dashboard", plus copyable
  `beacon upgrade` for "update everything from the terminal".
- **Host-wide lock visibility** (from P1): while any beacon upgrades, the
  others' Updates pages show "Host busy: beacon X is upgrading to Y".
- **Monotonic host CLI**: `updateHostCli` fast-forwards only (skip + note when
  target ≤ installed). Fixes F11.
- **Lockstep template guard**: template sync only runs when the rendering CLI
  version == the beacon's pinned `BEACON_VERSION` (always true in the helper
  and in `upgradeOne` after the pin write; `beacon restart` on a skewed beacon
  skips the sync and prints "run `beacon upgrade`"). Fixes F10.
- **Ingress-change surfacing** (F12): if the helper detects ingress template
  drift it cannot apply, finish with a "succeeded, action needed" note instead
  of silence.

**Rejected for now:**
- *Fleet upgrade from the web* (one click upgrades all beacons): blast-radius
  surprise (kicks players on sibling servers), and per-beacon status files live
  in volumes the helper doesn't mount. Revisit if operators ask.
- *Host supervisor agent (systemd)*: most robust, but breaks the
  "`curl | sh` + containers only" install story. Revisit later if helper
  reliability remains insufficient.

## Implementation notes (what shipped)

All of Phase 1 and Phase 2 landed in one PR, with these decisions/deviations:

- **Host-global lock (P1):** helper renamed to `beacon-upgrade-helper`
  (constants in `@beacon/shared/upgrade-helper`), labeled with the initiating
  project + target. `spawnUpgrade` refuses while one is RUNNING, reaps a
  finished one (persisting its log first), and treats a create name-conflict
  as "host busy". The terminal `beacon upgrade` checks the same lock before
  mutating (`packages/cli/src/upgrade-lock.ts`). The legacy per-project helper
  name is also checked/reaped for hosts mid-rollout. NOT done: a terminal
  upgrade does not itself create a lock container, so a web upgrade started
  *during* a terminal upgrade is still unguarded in that direction (small
  window, same operator; revisit if it bites).
- **Lifecycle executor scope:** kept per-beacon (own status file only).
  Beacon B applying a loadout while beacon A upgrades is legitimate; the
  host-wide lock applies to upgrades, not all lifecycle work.
- **TOCTOU (P2):** the status file goes active *before* the helper-image
  pull; every failure path after that finalizes it (`failed`) so the lock
  never sticks.
- **Deadlines (P3):** CLI `run()` gained `timeoutMs` (SIGTERM → SIGKILL).
  Pull and `up` get 10 min each, status/probe commands 30 s; admin-rpc's
  `docker.pull` already had a 10-min inactivity timeout. Cancel ("Cancel
  upgrade…" during progress, "Clean up & unlock" on a stale run) is allowed
  anytime behind an inline confirm — with bounded phases it's an emergency
  exit, not the primary recovery path.
- **Selective pulls (P4):** `deployBeacon` and `upgrade --no-restart` pull
  only the release-overlay services present in the compose config
  (`planPullServices`), with `--parallel 2`.
- **Resource gates (P5):** `@beacon/shared/host-resources`; floors 1 GiB RAM /
  4 GiB disk, overridable via `BEACON_UPGRADE_MIN_FREE_{MEM,DISK}_MIB` (0
  disables). Hard-refuse, before any mutation; checked in both
  `system.applyUpgrade` (instant UI answer) and `upgradeOne` (helper +
  terminal). Null readings (non-Linux) pass.
- **Helper constraints (P6):** 512 MiB memory cap (`MemorySwap` pinned to the
  same value), no AutoRemove.
- **Health gate (P7):** the wait loop polls compose state + container
  healthchecks every 10 s; the exec probes run once, as the final gate.
- **Evidence (P8):** helper logs persist to `<web-data>/upgrade-logs/` (last
  5) on reap/cancel; `system.upgradeLog` + `/api/admin/upgrade/log` expose the
  tail; the Updates failure view renders it.
- **Prune (P9):** after success, superseded `ghcr.io/…/beacon/*` images are
  removed, keeping current + previous + `latest` (`packages/cli/src/prune.ts`,
  `BEACON_IMAGE_REPO_PREFIX` for forks). In-use images are skipped. Disk-usage
  display on the Updates page was NOT included.
- **Multi-beacon (Phase 2):** Option 1 as proposed — `system.hostFleet`
  discovers siblings via compose labels on admin-rpc containers; the Updates
  page shows the fleet card (>1 beacon) and a "host busy" banner that
  suppresses Apply; host CLI updates are fast-forward-only
  (`installedHostCliVersion`); template sync requires CLI/pin lockstep in both
  `upgradeOne` and `beacon restart` (dev builds exempt); helper runs on
  shared-ingress hosts append the "run `beacon up` on the host once" note.

Deferred (from the original open questions): an explicit "update server
image" action for upstream (itzg/caddy/tailscale) refreshes — upgrades no
longer touch them, so refreshing them is now a deliberate act that belongs
near the server/loadout controls.

## Follow-up: the loadout-revert self-heal (2026-06-17)

Symptom: a `beacon upgrade` (CLI or web) left the loadout "not reconciled" —
the server came back on `.env` seed defaults (Paper, no mods, default MOTD)
even though the loadout/cache were intact in the DB. Root cause: the upgrade's
`composeUpPreservingMinecraft` relies on the `sh.beacon.managed` label to skip
recreating the Minecraft container, but `.env` (which admin-rpc can't write)
stays the stale seed forever — so any path that does a plain `docker compose
up` on that container rebuilds it from `.env` and reverts the applied loadout.
And it is **self-perpetuating**: the compose-recreated container carries no
label, so every later upgrade/restart reverts it again, and nothing re-applied.
The label was the *sole* correctness mechanism, and it fails open (a pre-label
install, a `compose config` read failure, a momentarily-absent container, a
manual `docker compose up`).

Fix (see docs/LOADOUTS_SOURCE_OF_TRUTH.md → "Compose interaction"): a
`server-config-reconciler` in admin-rpc now converges the live container back
to the last-applied state automatically when it drifts out of band, re-stamping
the label in the process — so a revert that slips through heals on the next
tick instead of stranding the server. It keys on env drift AND a missing
`sh.beacon.managed` label, so it also catches reverts the env diff can't see
(an image-only loadout pinned via `BEACON_JAVA_VERSION`, a modConfig-only
loadout, or one matching the `.env` seed): those lose the label too, and the
reconcile re-stamps it and re-resolves the image. The CLI split-up was also hardened so a
known-managed container is never recreated from `.env` even when the service
list can't be read. `lifecycle.recreate` remains the single authoritative
writer of the container's env/image/label; the reconciler and the label guard
are layers around it, not parallel lifecycle paths.
