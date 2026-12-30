import * as React from "react";
import Link from "next/link";
import { Boxes, FileCog, Package } from "lucide-react";

import { clientPackLoaderLabel, isClientPackLoader } from "@beacon/shared/client-pack";
import { modProviderLabel } from "@beacon/shared/mod-provider";
import { parseServerModsSelection, serverModKey } from "@beacon/shared/server-mods-service";
import {
  Badge, Card, CardContent, CardHeader, CardTitle,
  Tabs, TabsContent, TabsList, TabsTrigger,
} from "@thoughts-on-things/beacon-ui";
import { StagedModList, type StagedModListItem } from "@/components/mod-staged-list";
import { SettingsSummary } from "@/components/settings-summary";
import { ModUpdatesPanel } from "./mod-updates-panel";
import { modNoun, type LoadoutSummary, type ModsCatalog, type ModsTarget } from "./types";

export function SavedMods({
  loadout,
  target,
  catalog,
}: {
  loadout: LoadoutSummary;
  target: ModsTarget;
  catalog: ModsCatalog | null;
}) {
  const noun = modNoun(target.loaderKind);
  // The saved selection is authoritative even if a provider is unreachable.
  const metadata = new Map(catalog?.entries.map((e) => [serverModKey(e.entry), e]));
  const updates = new Map(catalog?.updates.map((u) => [serverModKey(u), u]));
  const serverMods = parseServerModsSelection(loadout.modsEnv).entries.map((entry) => {
    const key = serverModKey(entry);
    const info = metadata.get(key);
    const update = updates.get(key);
    const version = info?.entry.versionId === entry.versionId ? info.version : null;
    const previous = update?.fromVersionId === entry.versionId ? update.fromVersionNumber : null;
    return {
      slug: entry.slug,
      providerId: entry.provider,
      providerLabel: modProviderLabel(entry.provider),
      title: info?.project?.title ?? update?.title ?? entry.slug,
      iconUrl: info?.project?.iconUrl ?? update?.iconUrl ?? null,
      versionLabel: version?.versionNumber ?? previous ?? entry.versionId ?? "Unpinned",
      pinned: !!entry.versionId,
    };
  });
  const loader = isClientPackLoader(target.loaderId) ? target.loaderId : loadout.clientLoader;
  const clientMods = loadout.clientMods.map((mod) => ({
    slug: mod.slug,
    providerId: mod.provider,
    providerLabel: modProviderLabel(mod.provider),
    title: mod.title,
    iconUrl: mod.iconUrl,
    versionLabel: mod.versionNumber || mod.versionId || "Unpinned",
    pinned: !!mod.versionId,
    description: mod.reason,
    badges: <Badge tone="muted" size="sm">{mod.required ? "Required" : "Optional"}</Badge>,
  }));

  return (
    <Tabs defaultValue="server">
      <TabsList>
        <TabsTrigger value="server">
          <Boxes className="size-3.5" aria-hidden /> Server {noun.many}
        </TabsTrigger>
        <TabsTrigger value="client">
          <Package className="size-3.5" aria-hidden /> Client pack
        </TabsTrigger>
      </TabsList>
      <TabsContent value="server" className="mt-5 space-y-5">
        <Card>
          <CardHeader>
            <CardTitle>Server {noun.many} · {target.loaderLabel} {target.mcVersion}</CardTitle>
          </CardHeader>
          <CardContent>
            <SavedList items={serverMods} empty={`No server ${noun.many} in this loadout.`} />
          </CardContent>
        </Card>
        {catalog && catalog.updates.length > 0 ? (
          <ModUpdatesPanel updates={catalog.updates} stagedEnv={loadout.modsEnv} noun={noun} />
        ) : null}
        {loadout.modConfig.map((file) => (
          <Card key={file.path}>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 wrap-anywhere">
                <FileCog className="size-4 shrink-0 text-text-faint" aria-hidden /> {file.path}
              </CardTitle>
            </CardHeader>
            <CardContent><SettingsSummary values={file.values} /></CardContent>
          </Card>
        ))}
      </TabsContent>
      <TabsContent value="client" className="mt-5">
        <Card>
          <CardHeader>
            <CardTitle className="wrap-anywhere">{loadout.clientPackName || "Client pack"}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <SettingsSummary values={{
              Loader: loader ? clientPackLoaderLabel(loader) : "Vanilla",
              ...(loadout.clientLoaderVersion && { Version: loadout.clientLoaderVersion }),
              ...(loadout.clientPackSummary && { Summary: loadout.clientPackSummary }),
              Access: loadout.shared ? (
                <Link className="text-primary underline" href={`/i/${loadout.id}`}>
                  Public install link
                </Link>
              ) : "Members only",
            }} />
            <SavedList items={clientMods} empty="No client mods in this loadout." />
          </CardContent>
        </Card>
      </TabsContent>
    </Tabs>
  );
}

function SavedList({ items, empty }: { items: StagedModListItem[]; empty: string }) {
  return items.length > 0
    ? <StagedModList items={items} className="wrap-anywhere" />
    : <p className="text-sm text-text-muted">{empty}</p>;
}
