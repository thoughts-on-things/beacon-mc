"use client";

import * as React from "react";
import {
  WORLD_LEVEL_TYPE_LABELS,
  type WorldLevelType,
} from "@beacon/shared/world-level-types";
import {
  Box,
  CircleDot,
  Download,
  Globe2,
  MoreHorizontal,
  Pencil,
  Sparkles,
  Trash2,
} from "lucide-react";

import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@thoughts-on-things/beacon-ui";

import { ActivateWorldButton } from "./activate-world-button";
import { DeleteWorldButton } from "./delete-world-button";
import { EditDetailsButton } from "./edit-details-button";
import { RenameWorldButton } from "./rename-world-button";
import { WorldDetailFields } from "./world-detail-fields";

export type WorldRowModel = {
  name: string;
  active: boolean;
  status: "ondisk" | "staged";
  dimensions: ("overworld" | "nether" | "end")[];
  sizeBytes: number | null;
  lastModifiedMs: number | null;
  staged: {
    seed: string | null;
    levelType: WorldLevelType;
    hardcore: boolean;
    generateStructures: boolean;
    generatorSettings: string;
    createdAt: number;
    createdByUserId: string | null;
  } | null;
  metadata: {
    description: string | null;
    fields: { label: string; value: string }[];
  };
};

export function WorldRow({
  world,
  activeName,
  canActivate,
  downloadable,
}: {
  world: WorldRowModel;
  activeName: string;
  canActivate: boolean;
  downloadable: boolean;
}) {
  return (
    <li className="flex items-start gap-3 py-4 first:pt-0 last:pb-0">
      <span
        className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-block border border-border-strong bg-muted/40 text-text-faint shadow-(--shadow-block-sm)"
        aria-hidden
      >
        <Globe2 className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-display text-foreground">
            {world.name}
          </span>
          {world.active ? (
            <Badge tone="success" size="sm">
              Active
            </Badge>
          ) : null}
          {world.status === "staged" ? (
            <Badge tone="warning" size="sm">
              Staged
            </Badge>
          ) : (
            <Badge tone="muted" size="sm">
              On disk
            </Badge>
          )}
          {world.staged ? (
            <Badge tone="outline" size="sm">
              {prettyLevelType(world.staged.levelType)}
            </Badge>
          ) : null}
          {world.metadata.fields.length > 0 || world.metadata.description ? (
            <Badge tone="primary" size="sm" className="inline-flex items-center gap-1">
              <Sparkles className="size-3" aria-hidden /> Details
            </Badge>
          ) : null}
        </div>
        {world.metadata.description ? (
          <p className="mt-2 max-w-2xl text-sm text-text-secondary">
            {world.metadata.description}
          </p>
        ) : null}
        {world.metadata.fields.length > 0 ? (
          <WorldDetailFields
            fields={world.metadata.fields}
            className="mt-2 max-w-2xl"
          />
        ) : null}
        <dl className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-text-secondary">
          {world.dimensions.length > 0 ? (
            <div className="inline-flex items-center gap-1.5">
              <Box className="size-3.5 text-text-faint" aria-hidden />
              <dt className="sr-only">Dimensions</dt>
              <dd>{world.dimensions.map(prettyDimension).join(" · ")}</dd>
            </div>
          ) : null}
          {world.sizeBytes != null ? (
            <div className="inline-flex items-center gap-1.5">
              <dt className="text-text-faint">Size</dt>
              <dd className="font-mono">{formatBytes(world.sizeBytes)}</dd>
            </div>
          ) : null}
          {world.lastModifiedMs ? (
            <div className="inline-flex items-center gap-1.5">
              <dt className="text-text-faint">Last touched</dt>
              <dd className="font-mono">{formatAge(world.lastModifiedMs)}</dd>
            </div>
          ) : null}
          {world.staged ? (
            <>
              {world.staged.hardcore ? (
                <div className="inline-flex items-center gap-1.5">
                  <dt className="sr-only">Mode</dt>
                  <dd className="text-mc-redstone">Hardcore</dd>
                </div>
              ) : null}
              {!world.staged.generateStructures ? (
                <div className="inline-flex items-center gap-1.5">
                  <dt className="sr-only">Structures</dt>
                  <dd>No structures</dd>
                </div>
              ) : null}
              {world.staged.seed ? (
                <div className="inline-flex items-center gap-1.5">
                  <dt className="text-text-faint">Seed</dt>
                  <dd className="font-mono">{world.staged.seed}</dd>
                </div>
              ) : null}
            </>
          ) : null}
        </dl>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {world.active ? (
          <Badge tone="primary" size="sm" className="inline-flex items-center gap-1">
            <CircleDot className="size-3" aria-hidden /> Live
          </Badge>
        ) : canActivate ? (
          <ActivateWorldButton
            name={world.name}
            activeName={activeName}
            staged={world.status === "staged"}
          />
        ) : null}
        <RowMoreMenu world={world} downloadable={downloadable} />
      </div>
    </li>
  );
}

function RowMoreMenu({
  world,
  downloadable,
}: {
  world: WorldRowModel;
  downloadable: boolean;
}) {
  const [renameOpen, setRenameOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [detailsOpen, setDetailsOpen] = React.useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`More actions for ${world.name}`}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setDetailsOpen(true)}>
            <Sparkles className="size-4" aria-hidden /> Edit details…
          </DropdownMenuItem>
          {downloadable ? (
            <DropdownMenuItem asChild>
              <a
                href={`/api/admin/worlds/${encodeURIComponent(world.name)}/download`}
                download
              >
                <Download className="size-4" aria-hidden /> Download…
              </a>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              disabled
              title={
                world.status === "staged"
                  ? "Stage and activate this world before it can be downloaded"
                  : "Take a full snapshot of the active world first"
              }
            >
              <Download className="size-4" aria-hidden /> Download…
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={() => setRenameOpen(true)}
            disabled={world.active}
          >
            <Pencil className="size-4" aria-hidden /> Rename…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            tone="destructive"
            onSelect={() => setDeleteOpen(true)}
            disabled={world.active}
          >
            <Trash2 className="size-4" aria-hidden /> Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <EditDetailsButton
        name={world.name}
        initial={world.metadata}
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
      />
      <RenameWorldButton
        name={world.name}
        open={renameOpen}
        onOpenChange={setRenameOpen}
      />
      <DeleteWorldButton
        name={world.name}
        status={world.status}
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
      />
    </>
  );
}

function prettyDimension(d: "overworld" | "nether" | "end"): string {
  if (d === "overworld") return "Overworld";
  if (d === "nether") return "Nether";
  return "End";
}

function prettyLevelType(t: WorldLevelType): string {
  return WORLD_LEVEL_TYPE_LABELS[t] ?? t;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let unit = 0;
  while (v >= 1024 && unit < units.length - 1) {
    v /= 1024;
    unit++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[unit]}`;
}

function formatAge(ms: number): string {
  const delta = Date.now() - ms;
  if (delta < 0) return "just now";
  const secs = Math.floor(delta / 1000);
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}
