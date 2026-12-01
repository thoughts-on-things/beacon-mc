import type { ReactNode } from "react";
import { requireAdmin } from "@/lib/auth-guards";
import { getServerInfo } from "@/lib/server-info";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import { ConsoleShell } from "@/components/console-shell";

export default async function AdminLayout({
  children,
}: {
  children: ReactNode;
}) {
  const me = await requireAdmin();
  const serverInfo = getServerInfo();
  const joinModel = buildJoinInstructionsModel(me.profile, serverInfo);
  return (
    <ConsoleShell me={me} serverInfo={serverInfo} joinModel={joinModel}>
      {children}
    </ConsoleShell>
  );
}
