import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Rocket,
  Server,
} from "lucide-react";
import { Markdown } from "@/components/markdown";

import { requireAdmin } from "@/lib/auth-guards";
import { getReleaseStatusSafe, type ReleaseStatus } from "@/lib/release-status";
import {
  getHostFleetAction,
  getUpgradeStatusAction,
  type HostFleet,
} from "@/lib/actions/upgrade";
import { pendingUpgradeStatus } from "@/lib/upgrade-status";
import type { UpgradeStatus } from "@beacon/shared/upgrade-status";
import { PageHeader } from "@/components/app-chrome";
import { UpgradePanel } from "./upgrade-panel";
import { Badge, Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";

export const dynamic = "force-dynamic";

/** Beacon's open-source repository: every release is built from it. */
const SOURCE_URL = "https://github.com/thoughts-on-things/beacon-mc";

export default async function UpdatesPage() {
  const me = await requireAdmin();
  const [status, upgrade, fleet] = await Promise.all([
    getReleaseStatusSafe(me),
    getUpgradeStatusAction(),
    getHostFleetAction(),
  ]);

  const upgradeActive = upgrade?.active ?? false;
  // Only forward an in-flight upgrade to the panel. A persisted terminal status
  // (a prior upgrade that already finished) must not mask the "Update to X"
  // button or be mistaken for an upgrade in progress.
  const pending = pendingUpgradeStatus(upgrade);

  // The host-wide upgrade lock is held by a SIBLING beacon: surface it and
  // suppress Apply. Our own upgrade renders as the progress panel instead.
  const selfProject = fleet?.beacons.find((b) => b.self)?.project ?? null;
  const hostBusy =
    fleet?.hostUpgrade && fleet.hostUpgrade.project !== selfProject
      ? fleet.hostUpgrade
      : null;

  return (
    <section className="space-y-6">
      <PageHeader
        eyebrow={
          <>
            <Rocket className="size-3.5" /> Admin
          </>
        }
        title="Updates"
        description="Track Beacon releases and see what's new since the version you're running. Beacon is open source, so every change is public on GitHub."
        actions={
          <Button asChild variant="outline" size="sm">
            <a href={SOURCE_URL} target="_blank" rel="noreferrer">
              Source on GitHub <ArrowUpRight className="size-3.5" aria-hidden />
            </a>
          </Button>
        }
      />

      {status === null ? (
        pending ? (
          <UpgradeStatusOnlyCard status={pending} active={upgradeActive} />
        ) : (
          <UnreachableCard />
        )
      ) : (
        <>
          <StatusCard
            status={status}
            upgradeActive={upgradeActive}
            upgradeStatus={pending}
            hostBusy={hostBusy}
          />
          {fleet && fleet.beacons.length > 1 ? <FleetCard fleet={fleet} /> : null}
          {status.releases.length > 0 ? (
            <div className="space-y-4">
              <h2 className="font-pixel text-sm uppercase tracking-[0.16em] text-text-faint">
                {status.current ? "What's new since " : "Latest releases"}
                {status.current ? (
                  <span className="font-mono text-foreground">
                    {status.current}
                  </span>
                ) : null}
              </h2>
              {status.releases.map((release) => (
                <ReleaseCard key={release.tag} release={release} />
              ))}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

function UpgradeStatusOnlyCard({
  status,
  active,
}: {
  status: UpgradeStatus;
  active: boolean;
}) {
  return (
    <Card>
      <CardContent className="p-5">
        <Notice tone="primary">
          <Rocket className="size-4 shrink-0 text-primary" aria-hidden />
          <span>
            Beacon is applying an update. Release checks will resume once the
            stack is stable.
          </span>
        </Notice>
        <UpgradePanel
          target={status.target}
          initialStatus={status}
          initialActive={active}
        />
      </CardContent>
    </Card>
  );
}

function StatusCard({
  status,
  upgradeActive,
  upgradeStatus,
  hostBusy,
}: {
  status: ReleaseStatus;
  upgradeActive: boolean;
  upgradeStatus: UpgradeStatus | null;
  hostBusy: { project: string | null; target: string | null } | null;
}) {
  const current = status.current ?? "latest";
  const showPanel =
    !hostBusy && (upgradeActive || (status.updateAvailable && !!status.latest));

  return (
    <Card>
      <CardContent className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-6">
            <VersionStat
              label="Running"
              value={current}
              hint={status.tracking === "latest" ? "tracking latest tag" : "pinned in .env"}
            />
            <div className="text-text-faint">→</div>
            <VersionStat
              label="Latest release"
              value={status.latest ?? "—"}
              hint={status.available ? "from the release feed" : "unavailable"}
            />
          </div>
          <UpdatePill status={status} />
        </div>

        {hostBusy ? (
          <Notice tone="warn">
            <AlertTriangle className="size-4 shrink-0" aria-hidden />
            <span>
              Host busy:{" "}
              {hostBusy.project ? (
                <>
                  beacon <span className="font-mono">{hostBusy.project}</span>
                </>
              ) : (
                "another beacon on this host"
              )}{" "}
              is upgrading{hostBusy.target ? (
                <>
                  {" "}to <span className="font-mono">{hostBusy.target}</span>
                </>
              ) : null}
              . One upgrade runs per host at a time — this beacon can update
              once it finishes.
            </span>
          </Notice>
        ) : !status.available ? (
          <Notice tone="warn">
            <AlertTriangle className="size-4 shrink-0" aria-hidden />
            <span>
              Couldn&apos;t reach the Beacon release feed
              {status.error ? ` (${status.error})` : ""}. Update checks read the
              public Atlas at <code className="font-mono">BEACON_ATLAS_URL</code>;
              confirm this host can reach it. No token is required.
            </span>
          </Notice>
        ) : showPanel ? (
          <UpgradePanel
            target={upgradeStatus?.target ?? status.latest ?? current}
            initialStatus={upgradeStatus}
            initialActive={upgradeActive}
          />
        ) : status.tracking === "latest" ? (
          <Notice tone="muted">
            <CheckCircle2 className="size-4 shrink-0 text-text-faint" aria-hidden />
            <span>
              This install tracks the moving <code className="font-mono">latest</code>{" "}
              tag, so it picks up new releases on the next recreate. Pin{" "}
              <code className="font-mono">BEACON_VERSION</code> for controlled,
              reviewable upgrades.
            </span>
          </Notice>
        ) : (
          <Notice tone="ok">
            <CheckCircle2 className="size-4 shrink-0 text-primary" aria-hidden />
            <span>You&apos;re running the latest Beacon release.</span>
          </Notice>
        )}
      </CardContent>
    </Card>
  );
}

// Multi-beacon hosts: make the per-beacon upgrade model explicit instead of
// letting operators discover version skew by surprise. Each beacon updates
// from its own dashboard; `beacon upgrade` on the host moves everything.
function FleetCard({ fleet }: { fleet: HostFleet }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="inline-flex items-center gap-2">
          <Server className="size-4 text-text-faint" aria-hidden />
          Beacons on this host
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="space-y-2">
          {fleet.beacons.map((beacon) => (
            <li
              key={beacon.project}
              className="flex flex-wrap items-center justify-between gap-2 rounded-block border border-border-strong bg-muted/20 px-3 py-2 text-sm"
            >
              <span className="inline-flex items-center gap-2">
                <span className="font-mono text-foreground">{beacon.project}</span>
                {beacon.self ? <Badge tone="primary" size="sm">This beacon</Badge> : null}
                {!beacon.running ? <Badge tone="muted" size="sm">Stopped</Badge> : null}
              </span>
              <span className="font-mono text-xs text-text-muted">
                {beacon.version ?? "unknown"}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-2xs text-text-faint">
          Updating here moves <strong>this beacon only</strong> — each beacon is
          updated from its own dashboard, one at a time per host. To update
          everything at once, run{" "}
          <code className="font-mono">beacon upgrade</code> on the host.
        </p>
      </CardContent>
    </Card>
  );
}

function UpdatePill({ status }: { status: ReleaseStatus }) {
  if (!status.available) return <Badge tone="muted">Unknown</Badge>;
  if (status.updateAvailable) return <Badge tone="primary">Update available</Badge>;
  if (status.tracking === "latest") return <Badge tone="muted">Latest tag</Badge>;
  return <Badge tone="success">Up to date</Badge>;
}

function ReleaseCard({ release }: { release: ReleaseStatus["releases"][number] }) {
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="inline-flex items-center gap-2">
            <span className="font-mono">{release.version}</span>
            {release.prerelease ? <Badge tone="muted" size="sm">Pre-release</Badge> : null}
          </CardTitle>
          <div className="flex items-center gap-3 text-2xs text-text-faint">
            {release.publishedAt ? (
              <time dateTime={release.publishedAt}>
                {new Date(release.publishedAt).toLocaleDateString(undefined, {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                })}
              </time>
            ) : null}
            <a
              href={release.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-text-muted hover:text-foreground"
            >
              Changelog <ArrowUpRight className="size-3.5" aria-hidden />
            </a>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {release.body.trim() ? (
          <Markdown>{release.body}</Markdown>
        ) : (
          <p className="text-sm text-text-faint">No release notes.</p>
        )}
      </CardContent>
    </Card>
  );
}

function VersionStat({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <div>
      <div className="font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
        {label}
      </div>
      <div className="mt-0.5 font-mono text-lg text-foreground">{value}</div>
      <div className="text-2xs text-text-faint">{hint}</div>
    </div>
  );
}

function Notice({
  tone,
  children,
}: {
  tone: "ok" | "warn" | "primary" | "muted";
  children: React.ReactNode;
}) {
  const toneClass = {
    ok: "border-primary/40 bg-primary/10 text-text-secondary",
    warn: "border-warning/45 bg-warning/10 text-text-secondary",
    primary: "border-primary/45 bg-primary/10 text-text-secondary",
    muted: "border-border-strong bg-muted/30 text-text-secondary",
  }[tone];
  return (
    <div
      className={`mt-4 flex items-start gap-2.5 rounded-block border px-3 py-2.5 text-sm ${toneClass}`}
    >
      {children}
    </div>
  );
}

function UnreachableCard() {
  return (
    <Card>
      <CardContent className="p-5">
        <Notice tone="warn">
          <AlertTriangle className="size-4 shrink-0" aria-hidden />
          <span>
            Couldn&apos;t reach admin-rpc to check for updates. Confirm the
            admin-rpc service is running, then refresh.
          </span>
        </Notice>
      </CardContent>
    </Card>
  );
}

