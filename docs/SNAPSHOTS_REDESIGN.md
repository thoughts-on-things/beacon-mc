# Snapshots & Backups: rework / redesign proposal

Status: **proposal / RFC**. This document is a deep dive into the current
snapshotting feature and a plan to rework it into a cohesive, powerful, and
cost-efficient backup-and-restore system. It does not change code on its own.

Related: [`ARCHITECTURE.md`](../ARCHITECTURE.md) (privilege boundary, RPC
allowlist), [`LOADOUTS_SOURCE_OF_TRUTH.md`](LOADOUTS_SOURCE_OF_TRUTH.md)
(the terraform/desired-state model), and the user docs at
`site/docs/manage/backups.mdx`.

---

## 1. TL;DR

- **The backend is already strong.** Save-safe archiving, scoped restore,
  pre-restore safety snapshots with rollback, S3 remotes, scheduling, and
  in-game announcements all exist and are well-built. **Restore is _not_
  missing** — it is fully implemented in `snapshot-restore.ts`; it is just
  buried in a per-row button, has no preview, and is undocumented.
- **The weaknesses are three:** (1) the storage engine is a full `tar.gz`
  every time — no dedup, no incremental — so disk and cloud cost grow
  linearly and uploads re-send the whole world nightly; (2) the UI is a flat,
  unscannable list with native browser confirms, off-page redirects, silent
  failures, and no "current state" or offsite visibility; (3) the feature is
  **conceptually disjoint** from loadouts and worlds, which capture nearly the
  same data and leave the system in self-inflicted drift after a restore.
- **The headline change** is to move world bytes onto a deduplicating,
  incremental, encrypted engine (**restic**), keeping the Beacon manifest as
  the config layer. This is the single biggest lever for performance, disk
  use, and cloud-storage cost (typically a ~10× reduction on both stored bytes
  and upload bandwidth for a Minecraft world).
- **The second change** is to make restore a first-class, previewable, safe
  flow with a non-destructive "restore as a new world" option, and to fix the
  loadout/world overlap so restoring never silently lies about server state.

---

## 2. What exists today (accurate inventory)

### 2.1 Backend (`apps/admin-rpc`) — mature

| Area | Where | Behavior |
| ---- | ----- | -------- |
| Create | `lib/backup.ts` | `kind: "full"` = `save-off` → `save-all flush` → `tar -czf` of `<level>/` + `config/` → `save-on`, with `save-on` restored on every exit path; `kind: "config"` = manifest only, instant. Runs as a streamed operation. |
| Manifest | `packages/shared/src/snapshot-manifest.ts` | `<id>.snapshot.json` sidecar (zod, schema v1): loader, MC version, managed-env allowlist values, mod list, world facet pointer, uploads, pinned, trigger, who/when. Filesystem is the source of truth — **no DB table**. |
| Restore | `lib/snapshot-restore.ts` | **Scoped** (world / config / both). Takes a `pre-restore` safety snapshot first (default on). World swap is O(1): rename live dirs aside to `.bak-<stamp>`, extract, clear Vantage cache; rolls the rename back on any failure. Config applies via `lifecycle.recreate` with `bypassLoadout: true`. Player-warning delay supported. |
| Mutate | `lib/snapshot-store.ts` | `rename`, `pin`/`unpin`, `delete`. Each calls `listSnapshots()` which reads **every** sidecar — O(n) per operation. |
| Remotes | `lib/s3-storage.ts`, `packages/shared/src/backup-remotes-service.ts` | S3-compatible (AWS / R2 / B2 / Wasabi / MinIO). After each snapshot the **whole** archive + manifest is streamed (multipart via `@aws-sdk/lib-storage`) to every enabled remote. Secret redacted across RPC. `remotes.test` does a 1-object list. |
| Schedule | `lib/backup-scheduler.ts`, `packages/shared/src/backup-policy-service.ts` | Daily/weekly at a UTC hour. Count-based retention (`keep newest N`), prunes only `full`, non-pinned, non-`pre-*`. Dedupe cursor in `scheduled_jobs.backup.auto`; survives restarts, fires a missed slot once. |
| Announce | `backup-policy-service.ts` | `tellraw @a` on start/finish (best-effort). |
| Disk | `verbs/system.ts` `diskUsage`, `lib/disk-usage.ts` | Recursively walks `DATA_DIR` and `BACKUPS_DIR` on each call. |

RPC verbs (allowlisted, admin-only, audited): `snapshot.{create,list,get,
restore,rename,pin,delete}`, `snapshot.remotes.{list,save,delete,test}`,
`snapshot.schedule.{get,set}`, `snapshot.announce.{get,set}`.

Pre-event safety snapshots already exist for restore, loader switch, and mod
apply (`pre-restore`, `pre-loader-switch`, `pre-mods-apply`) and are exempt
from pruning.

### 2.2 Web UI (`apps/web/.../admin/server/snapshots`) — simplistic & disjoint

- Page = `PageHeader` with **two** create buttons ("Save config" / "Snapshot
  now" — kind is chosen by _which button_, not in the dialog) over four stacked
  cards: Snapshot library, Scheduled snapshots, Announcements, Remote storage.
- Library is a flex `<ul>`, **not a table**: no sort, filter, search,
  grouping, or pagination; every row uses the same `Archive` icon.
- Restore is exposed (an elaborate per-row dialog with scope toggles, safety
  snapshot, delay/warning) but **buried**, with **no preview/diff** of what
  changes and only soft friction for an action that overwrites the live world.
- **Two native `window.confirm` / `window.alert`** dialogs (delete snapshot,
  delete remote) break the styled-dialog convention.
- Create and restore **redirect off the page** to the generic operation
  stream; no in-place progress, no return-with-toast.
- Pin/Delete give **no feedback** (no toast, no spinner; the `{ok:false}`
  result is discarded).
- **Vocabulary split:** UI says "snapshot," the data model/defaults say
  "backup" (e.g. the default announce text is "Server **backup** starting…").
- No relative timestamps (raw ISO UTC only). No **per-snapshot offsite
  indicator** despite remotes being a headline feature. No **current server
  state** anchor. Three of four loaders **swallow RPC errors** and render
  defaults, so a broken backend looks like a fresh, empty feature.
- Scheduling is coarse (daily/weekly, full-only, single UTC hour, single
  count-based retention, local-only). No download/export, no
  restore-from-upload, no bulk actions.

### 2.3 Docs / CLI / infra

- **Docs badly undersell the feature.** `backups.mdx` describes "snapshot the
  world + `rclone` it offsite yourself" and never mentions built-in S3
  remotes, config snapshots, scoped restore, pinning, safety snapshots, or
  announcements. It also implies a snapshot is a full `data/` backup; it is
  only `world/` + `config/`.
- **No CLI backup/restore** (intentional — dashboard-only, asserted by
  tests). The cost: if `web`/`admin-rpc` won't boot there is **no CLI path**
  to create or restore a backup. `beacon nuke` deletes `./backups` with no
  carve-out.
- `./backups` is created lazily by the admin-rpc entrypoint; ownership-fixing
  is best-effort (`chown … || chmod 0775 || true`) and the writability failure
  is surfaced only at backup time, only in the dashboard.

### 2.4 The disjoint conceptual model (the root of "feels disjoint")

- A **config snapshot ≈ a frozen loadout** — both capture loader, version,
  managed env, and mods. `loadouts.saveCurrent` and `snapshot.create
  kind:"config"` are near-duplicate "save my setup" actions.
- Restoring a config snapshot uses `bypassLoadout: true`, so it applies the
  config **authoritatively but leaves the active loadout untouched** → the
  loadout is now drifted/"not applied," reconciled only by a manual **"Import
  live changes"** click. Restore appears to leave the system inconsistent.
- A **world snapshot only captures the _active_ world** and restore overwrites
  the active level dir **without touching the `worlds` table**, so the
  multi-world Library can silently disagree with what's on disk. Conversely
  `worlds.delete`/`rename` are snapshot-unaware.
- The "which world" pointer (`LEVEL`) is moved by **three** code paths
  (loadout activate, world activate, config-snapshot restore).

---

## 3. Goals & non-goals for the rework

**Goals**

1. **Cost & performance:** sublinear disk and cloud growth via dedup +
   incremental; uploads that send only changed data; backups that don't stall
   the game (already nice'd elsewhere — keep that discipline).
2. **Trustworthy restore:** first-class, previewable, reversible, and with a
   non-destructive option. Verifiable integrity.
3. **Cohesion:** one clear mental model across snapshots, loadouts, and
   worlds. No self-inflicted drift after a restore.
4. **Beautiful, scannable UI:** a backups _hub_ that shows current state,
   storage/cost, and a filterable timeline — on-brand block & pixel.
5. **Configurability:** retention policies, encryption, schedules, include-set,
   per-remote behavior, all discoverable.
6. **Honest docs** and a disaster-recovery escape hatch.

**Non-goals**

- World-editing or chunk-surgery UI.
- Continuous/streaming replication (CDP). Scheduled + on-demand is enough for
  the friends-and-family target.
- Multi-server fleet backup orchestration (one MC instance per beacon stands).

---

## 4. Design principles

- **Local repo is the source of truth; remotes are mirrors.** Preserve the
  current "a remote being down never fails a snapshot" guarantee.
- **Immutability of restore points; reversibility of restores.** Keep the
  pre-restore safety snapshot and the rename-aside rollback.
- **Privilege boundary unchanged.** Everything stays behind `admin-rpc` verbs
  with role re-checks + audit. No new capability in `web`.
- **Save-safe always.** Any world capture keeps `save-off` → flush → … →
  `save-on` on every exit path.
- **Degrade loudly, not silently.** Surface engine/remote/integrity failures.

---

## 5. The redesign

### Pillar 1 — Storage engine: deduplicated, incremental, encrypted

**Problem.** Every `full` snapshot is a complete `tar -czf` of the world.
A 10 GB world → ~4 GB archive; 30 daily copies = ~120 GB locally **and** ~120
GB in **each** remote, with ~4 GB re-uploaded nightly. Minecraft region files
change incrementally, so we are storing and shipping almost the same bytes over
and over.

**Proposal.** Move the **world facet** onto **[restic](https://restic.net)** —
a single static Go binary (MIT, ~25 MB) that fits the existing "ship a tool in
the admin-rpc image" pattern (it already ships the native Vantage binary and
shells out to `tar`/`java`). Keep the Beacon **manifest** as the config layer.

What restic buys us, mapped to the goals:

| Capability | Today | With restic |
| ---------- | ----- | ----------- |
| Dedup | none | content-defined chunking; unchanged chunks stored once across all snapshots |
| Incremental | none (full tar each time) | only new/changed chunks scanned, stored, and uploaded |
| Disk for N daily snapshots of a 10 GB world | ~N × 4 GB | ~4 GB + small daily deltas (often ~10× less) |
| Offsite | whole archive re-uploaded per remote | `restic copy` ships only new chunks |
| Encryption | none | repo-level AES-256 by default |
| Retention | count-based, local only | GFS: `forget --keep-hourly/daily/weekly/monthly` + `prune`, per repo (local and remote) |
| Integrity | none | `restic check` (+ `--read-data-subset` sampling) |
| Restore | extract whole tar | full or **path-scoped** (`restic restore --include`), to any target dir |

**Topology.** A local restic repository under `BACKUPS_DIR` is primary;
each enabled remote is a restic repo on its S3 backend, and snapshots are
mirrored with `restic copy` (chunk-level, so cheap). This mirrors today's
"local source of truth, push offsite" model — now incremental on both sides.
For cost-sensitive operators we can also support **direct-to-remote** repos
(no local copy) and provider hints (Cloudflare R2 = zero egress for restores,
Backblaze B2 = cheap storage, S3 Glacier/Deep Archive for cold tiers).

**Save-safe flow is preserved:** `save-off` → `save-all flush` → `restic
backup <level> config …` → `save-on`. The flush is the slow part once dedup
removes the re-archive cost.

**Restore mechanics stay atomic:** `restic restore` into `world.restoring/`,
then the same O(1) rename-aside swap and rollback we have today (don't restore
in place — keep the reversible swap). Temp space ≈ one world; documented.

**The config facet is unchanged conceptually** but moves into the restic
snapshot as well: the manifest JSON is included in the backup set and tagged
(`restic backup --tag beacon --tag kind=full`), so a restic snapshot is fully
self-describing and a remote carries everything needed to reconstruct a beacon.

**Honest tradeoffs (and mitigations).**

- _Repo password._ Lose it and backups are unrecoverable. Mitigate: generate
  on first use, store in `.env`/settings alongside the RCON secret, surface it
  once in the UI with a "save this" gate, and allow an explicit
  unencrypted-repo mode for operators who back up to already-trusted storage.
- _New dependency._ One more vendored binary; pin its version like
  `scripts/vantage-version.txt`.
- _Restore needs scratch space._ ~one world; documented; can restore only
  changed files for same-world rollbacks.
- _Operational learning curve._ Hidden behind verbs; operators never type
  restic. A CLI escape hatch (§5.5) exposes the raw repo for DR.

**Alternatives considered.** `tar --listed-incremental` (no dedup, fragile
level chains, painful retention); **borg** (excellent dedup but its remote
story wants borg-over-SSH, so S3 needs an `rclone` mount — restic's native S3
fits our S3-remotes model better); ZFS/btrfs snapshots (host-filesystem
dependent, not portable, can't assume the FS). **rustic** (restic-compatible,
Rust) is a credible drop-in if we want to avoid Go — restic is the safe
default. If we decide against any new binary, the fallback is "tar +
`--listed-incremental` weekly-full/daily-incremental chains," which captures
_some_ of the win but none of the dedup or cross-snapshot sharing.

**Index in SQLite (independent of restic, do it regardless).** Add a
`snapshots` table that caches manifest metadata (id, name, note, pinned, kind,
trigger, sizes, created_at, created_by, per-remote upload state, integrity
status) reconciled from the repo on boot and after each op. This kills the O(n)
sidecar reads in `getSnapshot`/`rename`/`pin`/`delete` and powers cheap UI
sort/filter/search/pagination. The repo stays the source of truth; the table is
a rebuildable cache.

### Pillar 2 — A coherent conceptual model

Lock the vocabulary and the boundaries:

- **Loadouts = configurations you switch between** (mutable desired state;
  carry the client pack + per-mod config).
- **Snapshots = restore points / backups** (immutable, time-stamped; world
  bytes + a config manifest; for rollback and disaster recovery).
- **Worlds = maps** (level dirs + generation params/metadata).

Concrete changes:

1. **Make restore loadout-aware** so it never leaves the system lying. After a
   config (or full) restore, default to **reconciling the active loadout** to
   the restored state — either write-through into the active loadout or offer,
   in the restore dialog, "Update the active loadout to match (recommended)"
   so there is no surprise drift and no manual "Import live changes" step. Keep
   the bypass available as an advanced opt-out.
2. **Resolve the config-snapshot ⇄ loadout duplication.** Recommended:
   reframe "Save config" as **"Save as loadout"** (it already produces a frozen
   recipe — make it a real, switchable, inactive loadout), and let snapshots
   focus on backups (world + config). Add a snapshot row action **"Clone as
   loadout"** so any backup's config can become a switchable loadout. This
   removes one of two parallel "save my setup" stores. _(Product decision —
   see §8.)_
3. **Bridge world snapshots ↔ the worlds Library.** A world restore should
   update or create the target `WorldRecord` (`lastVersion`, generation params,
   metadata). The worlds Library shows "_N snapshots_" per world with inline
   "Snapshot" / "Restore," and deleting a world offers to delete its snapshots.
4. **Per-world snapshots.** Now that multi-world is first-class, allow
   snapshotting a specific (even inactive) world, so snapshots and the worlds
   Library reference the same named entities instead of only "whatever `LEVEL`
   happens to be."

### Pillar 3 — Restore as a first-class, previewable, safe flow

Restore exists; make it _trustworthy and obvious_.

- **Preview / diff before commit.** Use the manifest we already capture to show
  exactly what will change: `MC 1.21.4 → 1.21.1`, `+3 mods / −1 mod`, `world
  rolls back 2 days (4.2 GB, 18,402 chunks changed)`, "loader Paper →
  Fabric." No more "restore and find out."
- **Non-destructive option: "Restore as a new world."** Extract the snapshot
  into a new named world and (optionally) switch to it, leaving the live world
  intact. This is the safest path and ties directly into multi-world. The
  current overwrite-in-place becomes one of two explicit choices.
- **Right-sized friction.** Keep the default-on pre-restore safety snapshot and
  show the reversal path ("you can undo this from _Before restore: …_"). For an
  in-place world overwrite, require a typed confirmation or an explicit "I
  understand this replaces the live world" check — not just a toggle default.
- **In-place progress.** Stream the operation in a slide-over on the backups
  page and land back with a toast + the new "current state," instead of
  redirecting to the generic operation screen.
- **Granular restore (stretch).** restic path-scoping enables "restore one
  dimension," "restore `playerdata/<uuid>`," or "restore `config/` only"
  without a full world swap.

### Pillar 4 — Beautiful, scannable UI/UX (block & pixel)

The tokens are already on-brand; the gap is information architecture. Replace
the four stacked cards with a **Backups hub**:

- **Current-state strip (top).** A bevelled `KpiStrip`-style row: live
  config (loader · version · active world), **last backup** (relative —
  "2h ago"), **protected size**, **storage used** with a local meter + one
  chip per remote, **next scheduled** backup, and a **health** pill (last
  backup ok? offsite ok? last integrity check?). This is the missing "anchor."
- **Timeline list.** Grouped by day with relative timestamps; differentiated
  kind/trigger icons; size **and incremental delta** ("+142 MB"); **per-remote
  offsite badges** (`✓ R2  ✓ B2`); pinned star; name/note. Real semantics:
  sort, filter (kind / trigger / date range), search by name, and
  virtualized/paginated for long histories. Built on the `Table*` primitives,
  not a flex `<ul>`.
- **Row actions** in a styled `DropdownMenu` + styled confirm `Dialog`s (kill
  the native `window.confirm`/`alert`): **Restore** (primary), **Restore as
  new world**, **Download / Export**, **Verify**, **Rename**, **Pin**, **Clone
  as loadout**, **Delete**. Every mutation shows a spinner and a toast.
- **Bulk actions:** multi-select pin/delete/verify.
- **Settings** consolidated into a clear area (tabs or a settings panel):
  Schedule, Retention, Encryption, Remotes, Announcements — one shared
  auto-save indicator, not two implementations.
- **Loud failure states** replacing the silent default fallbacks; a small
  "Backup history / log" surface for the last runs and any errors.
- **Empty states with inline action buttons** (the primitive supports it).
- **Unify the vocabulary** end to end — pick "Snapshots" (user-facing) and
  rename the `backup.*` settings keys/defaults to match, or vice-versa, but
  stop mixing them in copy.

Create gets a single button with the **kind chosen in the dialog** (Full vs
Config), plus name/note/tags and a "also upload now" hint when remotes exist.

### Pillar 5 — Powerful features & configurability

- **GFS retention** (keep N hourly/daily/weekly/monthly) per repo, local and
  remote independently, with a clear "what will be pruned next" preview.
- **Encryption** toggle + passphrase lifecycle (restic native).
- **Scheduled integrity checks** (`restic check`) + a "Verify now" action and a
  surfaced last-check result.
- **Configurable include-set.** Today's capture is `world/` + `config/` only.
  Let admins opt to include `server.properties`, `ops.json`, `banned-*.json`,
  `plugins/`/mods config, etc., so "full" can mean a true `data/` backup. State
  the default clearly so no one is surprised about what's protected.
- **Richer schedules:** multiple slots, hourly option, local-time picker with a
  UTC echo, and an optional separate config-only cadence.
- **Download / export** a snapshot (stream `restic dump` as a tarball) and
  **restore from an uploaded archive or a remote** — the fresh-host DR path.
- **Cost estimate** per remote: projected monthly storage given world size ×
  retention × observed dedup ratio, with provider-aware notes (R2 egress-free
  restores, B2 pricing, Glacier retrieval latency).
- **Failure notifications** (backup failed / offsite failed / integrity
  failed) routed through the planned native-push channel.
- **Extend pre-event safety snapshots** to Beacon/MC **upgrades** (the docs
  already warn upgrades can be one-way) and surface all `pre-*` captures as a
  distinct "automatic restore points" filter.
- **Provider-aware remote forms** (auto-require endpoint for R2/B2/Wasabi,
  preset endpoint templates), and per-snapshot upload status visible in the
  timeline.

### 5.5 Disaster recovery & the CLI escape hatch

Keep day-to-day in the dashboard, but add a thin **`beacon restore`** /
`beacon backup` CLI that talks to the same repo for the case where
`web`/`admin-rpc` won't boot — or at minimum document the raw `restic restore`
recovery path (repo location, how to supply the password, how to drop the
world back and `beacon up`). Add a `./backups` writability + repo-health check
to `beacon doctor`. Give `beacon nuke` an explicit "this also destroys N
backups" confirmation.

---

## 6. Data-model & API impact

- **New:** `snapshots` SQLite table (rebuildable cache/index; see §5.1) and a
  `backup.encryption` / repo-password setting. `backup.schedule` gains GFS
  fields; `backup.remotes` gains per-remote retention + repo kind. Manifest
  schema bumps to **v2** (engine = `restic|tar`, repo id, restic snapshot id,
  delta bytes, integrity status, include-set).
- **Changed verbs (backward-compatible inputs):** `snapshot.create` (kind in
  body already; add include-set + target world), `snapshot.restore` (add
  `mode: in-place|new-world`, `newWorldName`, `reconcileLoadout`),
  `snapshot.list`/`get` (served from the index; add filter/sort/pagination
  args), `snapshot.schedule.set` (GFS), `snapshot.remotes.save` (repo kind +
  retention).
- **New verbs:** `snapshot.verify` (integrity), `snapshot.download` (export),
  `snapshot.importArchive` (DR), `snapshot.estimateCost`, `snapshot.cloneAsLoadout`.
- **Unchanged invariants:** admin-only + audit on every verb; serial executor;
  rate limits on destructive verbs; `web` never touches the repo directly.

Legacy `.tar.gz` + `*.snapshot.json` remain **readable and restorable** so no
existing backup is orphaned (dual-engine read; see §7).

---

## 7. Migration & rollout (phased)

1. **Phase 1 — UI/IA + correctness (no engine change).** Backups hub,
   current-state strip, real table with filter/search, styled confirms,
   in-place progress + toasts, restore preview/diff, vocabulary unification,
   loud failures, SQLite index. Immediate, low-risk UX win on top of today's
   backend.
2. **Phase 2 — restic engine behind a flag.** New snapshots write to a restic
   repo; legacy tarballs still list and restore. `restic copy` to remotes.
   Encryption + integrity checks land here. Optional one-time import of legacy
   archives into the repo.
3. **Phase 3 — cohesion.** Loadout-aware restore (no more drift), "Clone as
   loadout," world-Library bridge, per-world snapshots, "restore as new world."
4. **Phase 4 — power & polish.** GFS retention, configurable include-set,
   download/export, restore-from-upload, cost estimates, notifications,
   `beacon restore` DR CLI, and a full docs rewrite (`backups.mdx`).

Each phase is independently shippable and leaves the feature working.

---

## 8. Open decisions (need a product call)

1. **Config snapshot vs. loadout (§5.2.2).** Fold "Save config" into loadouts
   and keep snapshots as backups (recommended), or keep both and rely on
   cross-links? This shapes the whole "save my setup" story.
2. **restic vs. tar-incremental vs. status quo (§5.1).** Adopt restic
   (recommended — best cost/perf), the lighter tar-incremental fallback, or
   defer the engine and ship only the UI/cohesion rework?
3. **Encryption default.** On by default (safer, but a lost password = lost
   backups) or opt-in?
4. **Default include-set.** Keep `world/` + `config/`, or expand "full" to a
   true `data/` backup (bigger, but matches user expectation)?
5. **Restore default mode.** Make "restore as a new world" the default
   (non-destructive) and overwrite-in-place the explicit choice?
6. **CLI surface.** Add `beacon backup`/`restore` for DR, or document the raw
   restic path only?
