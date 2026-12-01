# Loadouts as the single source of truth

> **Status: implemented through the derivation revamp (P0–P5), pending a live
> verify.** The original inversion (Phases 1–4 below) made the active loadout
> the *desired state*; the revamp made that hold mechanically: the container
> env is **derived** from declared state (never merged onto the previous
> container's env), loadouts/worlds live in real tables fed by a versioned
> data migration, drift covers all three state layers (loadout, container,
> `server.properties`), players are served the *applied* loadout, and a
> missing container can be materialized from a stored host profile. Unit +
> integration tested (real sqlite + mock docker); the recreate chokepoint
> changed again, so a live verify on a running stack is still owed. This
> document is the design of record.
>
> **Update — self-heal (the upgrade-revert fix).** The reconcile is no longer
> manual-only. A `beacon upgrade` / web update (or any plain `docker compose
> up`) that recreated the Minecraft container from the stale `.env` used to
> silently revert the applied loadout and *stay* reverted — the label that
> guards against it is self-perpetuatingly lost the moment it happens once, and
> nothing re-applied. A `server-config-reconciler` now converges the live
> container back to the last-applied state automatically (see "Compose
> interaction" → self-healing reconciler). Unit-tested; a live verify across a
> real upgrade is still owed.

## Goal (the terraform model)

A Beacon server is **declared, not imperatively configured**. The active
loadout is the *desired state* — loader/version, server rules, world, mods,
client pack — and the running server is *reconciled* to match it. Editing the
server means editing its loadout; "Apply" brings reality in line; drift is the
plan diff. Every surface (home Play, `/i/<id>`, the server config form) reads
from one authoritative definition.

## The derivation principle (the keystone)

The container env is a **pure function of declared state**:

```
containerEnv = base(profile/old container, minus the managed namespace)
             + resolved managed env (loadout replace-base + world overlay
               + enforced invariants)
```

`deriveContainerEnv` (managed-env-service) builds it: the old container's env
contributes ONLY keys outside Beacon's managed namespace (settings allowlist,
world-generation keys, LEVEL/MODRINTH_PROJECTS, enforced, BEACON_*, plus
whatever the last-applied cache tracked). Protected keys (EULA, RCON_*) always
carry forward — compose owns them.

This is what the old `mergeEnv(oldEnv, …)` could never do: **delete**. Under
the merge, a cleared setting had nothing left to override the old value, so it
rode every recreate forever; the no-op gate then skipped the "removal", the
cache dropped the key, and every drift badge said "In sync" over a container
running the old value. Loadout swaps half-applied (the old loadout's
`JVM_OPTS`/`MOTD` bled through), and a previous world's `SEED` leaked into the
next world's generation. Derivation closes the whole class.

Consequences the rest of the system enforces:

- **Loadouts are total.** TYPE + VERSION are required pins: the editor
  materialises the values it displays, `loadouts.activate` refuses unpinned
  loadouts, and the recreate self-heals a legacy active loadout by adopting
  the live pins (logged, written through). A boot-safety guard keeps the pins
  even for bypassing applies (pre-pin snapshot restores).
- **World-generation keys never persist.** `loadoutActivationPatch` clears
  them; the staged-world overlay re-supplies them for exactly the recreate
  that generates the world.
- **`server.properties` is reconciled too.** itzg only rewrites properties
  whose env keys are SET, so the applied-properties ledger
  (`mc.appliedProperties`) tracks what the declared env manages; when a key
  leaves the set, the recreate writes the property's vanilla default back
  during the stopped window (server-properties.ts). "Unset = actual default"
  holds end to end.

## Ownership taxonomy

`classifyEnvKey` (server-env-spec) is the one answer to "who owns this key":

| Scope | Owns | Examples |
| --- | --- | --- |
| `beacon-protected` | compose control plane; never settable | EULA, RCON_* |
| `beacon-enforced` | invariants pinned every recreate | whitelist, ONLINE_MODE, REMOVE_OLD_MODS |
| `beacon-internal` | BEACON_* pseudo-keys, stripped from container env | BEACON_JAVA_VERSION (allowlisted ⇒ loadout) |
| `world` | generation-time params on the world record | SEED, LEVEL_TYPE, HARDCORE, … |
| `loadout` | the declared server definition | settings allowlist + MODRINTH_PROJECTS |
| `unknown` | raw-editor extras, tracked via the cache | — |

The settings catalog is version-aware (`sinceMinecraft` + `removedInMinecraft`
+ `settingsByCategory({ mcVersion, presentKeys })`): forms render only the
knobs the running release actually has, keeping removed-but-set keys visible
with a badge so they can be cleared. One LEVEL_TYPE vocabulary (modern
`minecraft:*`; legacy ALL-CAPS rows normalize on read).

## Storage and backfill

Loadouts and worlds are **tables** (one row each; see app-schema), not JSON
arrays in `settings` — per-row integrity ended the mode where one malformed
legacy row hid every loadout and the next save destroyed them. World records
are durable: generation params are kept after generation (`stagedAt` /
`generatedAt` stamps) and carry metadata + the last-booted version that the
downgrade guard reads.

`settings-data-migration.ts` (run at admin-rpc boot, versioned, transactional,
audited) moves legacy JSON rows in: per-row salvage, quarantine for malformed
rows (`mc.loadouts.quarantine`), env sanitization (beacon/world-owned keys are
dropped — old captures bundled them and they failed every subsequent save),
pointer-format normalization, the three world maps merged, tombstones under
`<key>.legacy`.

The active-pointer backfill never adopts by recency: `decideActiveLoadout`
adopts a saved loadout only when it **matches live state**, otherwise it
captures live state as the active loadout — the adopted loadout becomes the
replace base for the next edit, so adopt-newest could silently flip a legacy
install onto an old experiment.

## Drift = plan, three ways

- **Plan drift** — `computeLoadoutDrift(active, cache)`: declared vs applied.
- **Out-of-band drift** — `computeOutOfBandEnvDrift(cache, liveEnv)`,
  symmetric: applied values the container lost AND live managed-namespace
  values the cache never applied.
- **Properties drift** — `computePropertiesDrift(file, declaredEnv)`: the
  data-dir `server.properties` vs declared env, surfaced via `loadouts.list`.

`computeApplyPlan(loadout, cache, liveEnv)` is the terraform plan as one pure
function — the same activation-patch derivation the recreate applies, diffed
against live. The editor's save bar renders it ("N changes to apply") with an
inline Apply; plan, apply, and badges cannot disagree.

## Players see applied state

`commitDesiredState` snapshots the loadout the apply reconciled to
(`mc.appliedLoadout`). Every player-facing surface for the ACTIVE loadout —
home Play, `/api/play`, `/i/<id>`, manifest.json, the `.mrpack` download —
serves the snapshot (`getServedLoadout`), so a saved-but-unapplied edit never
hands players a pack the running server can't match. Bypassing applies
(snapshot restore) leave the snapshot alone.

## Lifecycle invariants (unchanged from the inversion)

- **Exactly one active loadout** once anything is configured
  (`ensureActiveLoadout`, backfilled at the recreate chokepoint).
- **Late commit**: the loadout write-through, pointer move, managed-env cache,
  properties ledger, world version, applied snapshot, and host profile are
  persisted only after a healthy boot (or the no-op skip) — a failed recreate
  changes no db state and rolls the container back.
- **Edits write through**: `lifecycle.recreate` folds the delta into the
  active loadout (`resolveRecreateEnv`); `mc.managedEnv` is the last-applied
  cache, never an editing surface.
- **Validation at save, not apply**: mod compatibility — required-dependency
  closure, loader/MC/side checks — is verified as the loadout is authored.
  The editor resolves the selection live (`mods.resolveSelection`),
  **auto-selects the required dependencies it can confidently pin** (operator
  can change the version or remove the parent), and surfaces what it can't.
  `loadouts.save` re-runs the check and returns plain-language warnings (the
  mod's name, never a raw Modrinth project id). Activation therefore gates
  only on env validity, the pins, and the per-world downgrade guard — it never
  dead-ends on a cryptic mod error after the switch dialog closed. itzg still
  reconciles the declared mod set on boot, and saving the active loadout
  returns the downgrade warning immediately instead of failing minutes into an
  apply.

## Compose interaction

Compose creates the `minecraft` container on first deploy from `.env`; from
the first apply onward Beacon owns its env/image (`sh.beacon.managed` label;
the CLI's split `compose up` never recreates a managed container — see
packages/cli/src/compose-up.ts). `.env` is the seed and is never rewritten by
admin-rpc (it can't reach it), so after the first apply `.env` and the desired
state diverge permanently — every plain `docker compose up` on the Minecraft
container is therefore a *revert* to the seed. The label is what stops that, but
it is a single point of failure: a container compose recreates carries no label,
so once any path reverts the container the loss is **self-perpetuating** (every
later up reverts it again, since it still has no label). Three layers harden
this, in order of authority:

- **`lifecycle.recreate` is the one authoritative writer** of the container's
  env/image/label. Every recreate re-stamps `sh.beacon.managed`
  (`buildRecreatePayload`), so the label is restored whenever Beacon applies.
- **A self-healing reconciler converges out-of-band reverts automatically.**
  `server-config-reconciler` (admin-rpc, sibling to the allowlist/op
  reconcilers; boot tick + 60s cadence) checks the live container against the
  last-applied state two ways: env drift (`computeOutOfBandEnvDrift`) **and** a
  missing `sh.beacon.managed` label. The label is the canonical "compose
  recreated this out of band" signal and catches the cases the env diff can't:
  an image-only loadout pinned via `BEACON_JAVA_VERSION` (stripped from
  `Config.Env`, so invisible to the env diff), a modConfig-only loadout, or one
  matching the `.env` seed — all revert with no env drift but lose the label.
  On either, it enqueues a `lifecycle.recreate { reconcileToAppliedEnv: true }`
  that re-applies exactly the last-applied state and re-stamps the label (the
  recreate also re-resolves the image) — **without** auto-applying un-applied
  loadout edits (that stays a manual Apply) and without touching the pointer or
  applied snapshot. The recreate's no-op gate skips a destructive recreate only
  when env+image match **and** the label is already present, so a label-only
  revert still recreates to re-stamp it (Docker labels are immutable
  post-create). It never auto-starts a stopped server, defers while an upgrade
  holds the lifecycle lock, and backs off on a heal that keeps failing. This is
  what makes a `beacon upgrade` (or a manual `docker compose up`) that reverted
  the container heal itself instead of stranding the server on `.env` defaults
  until someone clicks Apply.
- The recreate captures a **host profile** (`mc.containerProfile`: image,
  HostConfig, networks, labels, healthcheck, and the base env — compose's
  control plane only). If the container is ever missing (manual `docker rm`,
  a half-finished teardown), `lifecycle.recreate` **materializes** it from
  the profile + declared state instead of dead-ending. First boot still
  belongs to compose: no profile, clear error. (The reconciler never
  materializes a missing container in the background — that stays an explicit
  operator action.)

Out-of-band changes are still surfaced (symmetric env drift + properties drift
banners) for visibility; the reconciler is what acts on the env divergence. The
CLI split-up is hardened too: a *known-managed* container is never recreated
from `.env`, even when the compose service list can't be read (it falls back to
a non-recreating up rather than the old destructive plain `up`).

## History: the original inversion (Phases 1–4)

The pre-revamp migration that established the model, kept for the record:
Phase 1 the always-one-active invariant (`decideActiveLoadout` /
`ensureActiveLoadout`); Phase 1b the recreate-time backfill; Phase 2 recreate
derives from the active loadout with write-through (`resolveRecreateEnv`),
world keys riding as a one-time overlay; Phase 3 activate collapsed into
set-desired + apply with the pointer moving only on a healthy boot; Phase 4
`mc.managedEnv` demoted to the last-applied cache. The decisions taken there
(ad-hoc edits write through; managedEnv as cache; loadout as replace base;
deleting the active loadout blocked while it's the only one) all still stand —
the revamp made them mechanically true rather than convention.
