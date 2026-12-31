import { ArrowRight, Megaphone, Settings2, TerminalSquare } from "lucide-react";
import Link from "next/link";

import { requireAdmin } from "@/lib/auth-guards";
import { rpc, RpcError } from "@/lib/rpc";
import { PageHeader } from "@/components/app-chrome";
import { SettingsSummary } from "@/components/settings-summary";
import { ManagedSettings } from "@/components/managed-settings";
import { managedSection } from "@/lib/managed-section";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";

import { db } from "@/db/client";
import { getChatAnnouncerConfig } from "@beacon/shared/chat-announcer-service";
import { DEFAULT_GAME_COMMAND_CONFIG } from "@beacon/shared/game-command-service";

import { ChatAnnouncerPanel } from "./chat-announcer-card";
import { GameCommandsPanel } from "./game-commands-card";

export const dynamic = "force-dynamic";

export default async function ServerConfigPage() {
  const me = await requireAdmin();
  const managed = managedSection("chat");
  const chatAnnouncer = await loadChatAnnouncer(me.session.user.id);
  const gameCommands = await loadGameCommands(me.session.user.id);

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <Settings2 className="size-3.5" /> Server
          </>
        }
        title="Config"
        description="Server-wide services that run no matter which loadout is active. Everything that defines the server itself — loader, version, world, mods, gameplay rules, and voice — lives in the active loadout's configuration."
      />

      {/* Where the rest of the old Config screen went. */}
      <Card className="mb-6 border-primary/40 bg-primary/5">
        <CardContent className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-text-secondary">
            Looking for memory, gameplay rules, the server loader, mods, or
            voice chat? You can find them in the active loadout. Rules like keep
            inventory and PvP are under{" "}
            <Link href="/admin/server/game-rules" className="text-primary underline underline-offset-2">
              Game rules
            </Link>
            .
          </p>
          <Button asChild variant="outline" size="sm" className="shrink-0">
            <Link href="/admin/server/loadouts">
              Open configuration
              <ArrowRight className="size-4" aria-hidden />
            </Link>
          </Button>
        </CardContent>
      </Card>

      <ManagedSettings managed={managed} subject="server announcements" layout="card">
        <CardHeader>
          <CardTitle className="inline-flex items-center gap-2">
            <Megaphone className="size-4 text-text-faint" aria-hidden />
            Server announcements
          </CardTitle>
          <CardDescription>
            A periodic in-game Beacon message with live player stats and a
            dashboard link. Independent of the active loadout.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {managed ? (
            <SettingsSummary values={{
              "Announce Beacon in-game": chatAnnouncer.enabled,
              Interval: `${chatAnnouncer.intervalMinutes} minutes`,
              Message: chatAnnouncer.message,
              "Mention commands": chatAnnouncer.announceCommands,
            }} />
          ) : (
            <ChatAnnouncerPanel config={chatAnnouncer} />
          )}
        </CardContent>
      </ManagedSettings>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="inline-flex items-center gap-2">
            <TerminalSquare className="size-4 text-text-faint" aria-hidden />
            In-game commands
          </CardTitle>
          <CardDescription>
            Chat commands players run in-game — a built-in <code>!wp</code> to drop map
            waypoints, plus custom commands you define. Server-driven; no client mod required.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <GameCommandsPanel
            config={gameCommands.config}
            builtins={gameCommands.builtins}
            custom={gameCommands.custom}
          />
        </CardContent>
      </Card>
    </section>
  );
}

async function loadChatAnnouncer(actingUserId: string) {
  try {
    return await rpc.call(
      "chat.announcer.get",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    console.warn("[admin] chat.announcer.get failed:", msg);
    return getChatAnnouncerConfig(db);
  }
}

async function loadGameCommands(actingUserId: string) {
  try {
    return await rpc.call(
      "game.commands.get",
      {},
      { userId: actingUserId, requestId: crypto.randomUUID() },
    );
  } catch (err) {
    const msg = err instanceof RpcError ? err.message : String(err);
    console.warn("[admin] game.commands.get failed:", msg);
    return { config: DEFAULT_GAME_COMMAND_CONFIG, builtins: [], custom: [] };
  }
}
