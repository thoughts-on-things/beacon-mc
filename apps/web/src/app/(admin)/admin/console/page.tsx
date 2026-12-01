import { Terminal } from "lucide-react";
import { requireAdmin } from "@/lib/auth-guards";
import { PageHeader } from "@/components/app-chrome";
import { readConsoleTail, readLatestConsoleSeq } from "@/lib/console";
import { ConsoleTerminal } from "./console-terminal";

export const dynamic = "force-dynamic";

export default async function ConsolePage() {
  const me = await requireAdmin();
  const initialLog = readConsoleTail(300);
  const initialSeq =
    initialLog.length > 0
      ? initialLog[initialLog.length - 1]!.seq
      : readLatestConsoleSeq();
  const operatorName = me.profile.mcUsername ?? me.session.user.name;

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Terminal className="size-3.5" /> Admin
          </>
        }
        title="Console"
        description="A live Minecraft server console. Run any server command over RCON and watch the server's output stream in real time. Every command is recorded in the audit log."
      />
      <ConsoleTerminal
        initialLog={initialLog}
        initialSeq={initialSeq}
        operatorName={operatorName}
        selfName={me.session.user.name}
      />
    </section>
  );
}
