import { ShieldCheck } from "lucide-react";

import { managedSection } from "@/components/managed-in-git-notice";
import { requireAdmin } from "@/lib/auth-guards";
import { PageHeader } from "@/components/app-chrome";
import { loadSecurityConsole } from "./_data";
import { SecurityConsole } from "./_components/security-console";

export const dynamic = "force-dynamic";

// Security posture + active defenses for this beacon: the identity/access
// invariants, the stealth + network-hardening controls, the admin-only
// reveal-IP / ban tools, and the live ban list. Server component fetches the
// first-paint bundle; the client console handles reveals and confirmations.
export default async function ServerSecurityPage() {
  const me = await requireAdmin();
  const data = await loadSecurityConsole(me.session.user.id);

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <ShieldCheck className="size-3.5" /> Server
          </>
        }
        title="Security"
        description="Your defenses at a glance — who can get in, what's exposed to the internet, and the tools to shut out abuse."
      />
      <SecurityConsole data={data} stealthManaged={!!managedSection("loadouts")} />
    </section>
  );
}
