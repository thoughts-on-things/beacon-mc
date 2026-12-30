import * as React from "react";
import Link from "next/link";
import { Boxes, FileCog, Package } from "lucide-react";

import { clientPackLoaderLabel, isClientPackLoader } from "@beacon/shared/client-pack";
import { modProviderLabel } from "@beacon/shared/mod-provider";
import { parseServerModsSelection, serverModKey } from "@beacon/shared/server-mods-service";
import {
  Badge,
  Tabs, TabsContent, TabsList, TabsTrigger,
} from "@thoughts-on-things/beacon-ui";
import { StagedModList, type StagedModListItem } from "@/components/mod-staged-list";
import { SettingsSummary } from "@/components/settings-summary";
import { ModUpdatesPanel } from "./mod-updates-panel";
import { modNoun, type LoadoutSummary, type ModsCatalog, type ModsTarget } from "./types";

const tabStyle = "rounded-none border-b-2 border-transparent px-3 pb-2 data-[state=active]:border-info data-[state=active]:bg-transparent data-[state=active]:text-info data-[state=active]:shadow-none";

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
      <TabsList className="flex h-auto justify-start rounded-none border-0 border-b border-info/25 bg-transparent p-0 shadow-none">
        <TabsTrigger value="server" className={tabStyle}>
          <Boxes className="size-3.5" aria-hidden /> Server {noun.many}
        </TabsTrigger>
        <TabsTrigger value="client" className={tabStyle}>
          <Package className="size-3.5" aria-hidden /> Client pack
        </TabsTrigger>
      </TabsList>
      <TabsContent value="server" className="mt-5 space-y-5">
        <section className="space-y-3">
          <h3 className="flex flex-wrap items-center gap-2 font-display text-lg font-semibold">
            Server {noun.many}
            <Badge tone="outline" size="sm">{target.loaderLabel} {target.mcVersion}</Badge>
          </h3>
          <SavedList items={serverMods} empty={`No server ${noun.many} in this loadout.`} />
        </section>
        {catalog && catalog.updates.length > 0 ? (
          <ModUpdatesPanel updates={catalog.updates} stagedEnv={loadout.modsEnv} noun={noun} />
        ) : null}
        {loadout.modConfig.map((file) => (
          <section key={file.path} className="space-y-3 border-t border-info/25 pt-4">
            <h3 className="flex items-center gap-2 font-display text-lg font-semibold wrap-anywhere">
              <FileCog className="size-4 shrink-0 text-text-faint" aria-hidden /> {file.path}
            </h3>
            <SettingsSummary values={file.values} />
          </section>
        ))}
      </TabsContent>
      <TabsContent value="client" className="mt-5">
        <section className="space-y-4">
          <h3 className="font-display text-lg font-semibold wrap-anywhere">
            {loadout.clientPackName || "Client pack"}
          </h3>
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
        </section>
      </TabsContent>
    </Tabs>
  );
}

function SavedList({ items, empty }: { items: StagedModListItem[]; empty: string }) {
  return items.length > 0
    ? <StagedModList items={items} className="wrap-anywhere" />
    : <p className="text-sm text-text-muted">{empty}</p>;
}
