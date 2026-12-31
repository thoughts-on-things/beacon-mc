import Link from "next/link";
import { Gavel } from "lucide-react";

import type { VerbOutput } from "@beacon/shared/rpc";
import { Button, EmptyState } from "@thoughts-on-things/beacon-ui";

import { requireAdmin } from "@/lib/auth-guards";
import { rpc, RpcError } from "@/lib/rpc";
import { PageHeader } from "@/components/app-chrome";

import { GameRulesPanel } from "./game-rules-panel";

export const dynamic = "force-dynamic";

// The running world's game rules, read live. A change is one console command,
// so nothing here needs an apply step or a restart.
export default async function GameRulesPage() {
  const me = await requireAdmin();
  const result = await loadGameRules(me.session.user.id);

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Gavel className="size-3.5" /> Server
          </>
        }
        title="Game rules"
        description="How the running world behaves. Changes take effect right away, without a restart, and stay with this world."
      />
      {result && result.unavailable === null ? (
        <GameRulesPanel rules={result.rules} />
      ) : (
        <EmptyState
          icon={<Gavel />}
          {...(result?.unavailable === "unsupported"
            ? {
                title: "Not available on this server",
                description:
                  "Pumpkin doesn't report its game rules. You can still set one from the console with /gamerule.",
                actions: (
                  <Button asChild variant="outline" size="sm">
                    <Link href="/admin/console">Open console</Link>
                  </Button>
                ),
              }
            : {
                title: result ? "The server is offline" : "Couldn't read the game rules",
                description: result
                  ? "Game rules are stored in the world, so Beacon needs a running server to show them."
                  : "The server didn't answer. It may still be starting. Try again in a moment.",
                actions: (
                  <Button asChild variant="outline" size="sm">
                    <Link href="/admin/server">Server status</Link>
                  </Button>
                ),
              })}
        />
      )}
    </section>
  );
}

async function loadGameRules(
  actingUserId: string,
): Promise<VerbOutput<"game.rules.get"> | null> {
  try {
    return await rpc.call(
      "game.rules.get",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    console.warn("[admin] game.rules.get failed:", msg);
    return null;
  }
}
