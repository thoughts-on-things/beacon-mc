import { Gauge } from "lucide-react";

import { managedSection } from "@/components/managed-in-git-notice";
import { requireAdmin } from "@/lib/auth-guards";
import { PageHeader } from "@/components/app-chrome";
import { loadPerformanceConsole } from "./_data";
import { PerformanceConsole } from "./_components/performance-console";

export const dynamic = "force-dynamic";

// Host-side monitoring console for this beacon. The server component fetches a
// first-paint bundle (current sample, the live series, snapshots, disk, recent
// operations); the client console then advances the live series and switches
// ranges against the persisted metrics tables. Everything charted is real
// telemetry — metrics the agent-free container can't reach are gated, not
// faked.
export default async function ServerPerformancePage() {
  const me = await requireAdmin();
  const data = await loadPerformanceConsole(me.session.user.id);

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Gauge className="size-3.5" /> Server
          </>
        }
        title="Performance"
        description="Live tick health, container resources, and persisted history — sampled from the server itself and the Docker socket."
      />
      <PerformanceConsole data={data} loadoutsManaged={!!managedSection("loadouts")} />
    </section>
  );
}
