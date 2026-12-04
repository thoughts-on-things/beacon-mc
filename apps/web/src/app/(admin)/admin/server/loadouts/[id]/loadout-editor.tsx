"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Boxes,
  Globe2,
  Layers,
  Loader2,
  Package,
  Save,
  Sliders,
  Type as TypeIcon,
} from "lucide-react";

import {
  SERVER_LOADERS,
  getLoaderByType,
  loaderVersionCompatibilityError,
  type ServerLoader,
} from "@beacon/shared/server-loader";
import {
  sanitizeLoadoutModConfig,
  type LoadoutModConfig,
} from "@beacon/shared/mod-config";

import { Button } from "@thoughts-on-things/beacon-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { Textarea } from "@thoughts-on-things/beacon-ui";
import { TooltipProvider } from "@thoughts-on-things/beacon-ui";

import { saveLoadout } from "@/lib/actions/loadouts";

import { ApplyLoadoutButton } from "../loadout-row";
import { computeApplyPlan, type LoadoutSummary } from "../types";
import { EnvSection } from "./env-section";
import { LoaderSection } from "./loader-section";
import { WorldSection } from "./world-section";

export type EditorWorld = {
  name: string;
  active: boolean;
  status: "ondisk" | "staged";
};

export function LoadoutEditor({
  loadout,
  worlds,
  liveTarget,
  isActive,
  appliedInSync,
  current,
}: {
  loadout: LoadoutSummary;
  worlds: EditorWorld[];
  liveTarget: { mcVersion: string; loaderId: string };
  isActive: boolean;
  /** Active loadout only: true when the saved loadout matches the
   *  last-applied state AND no out-of-band container change exists. */
  appliedInSync: boolean;
  /** The live state (last-applied cache + container env) the apply plan
   *  diffs against. */
  current: {
    managedEnv: Record<string, string>;
    liveEnv: Record<string, string>;
    containerAvailable: boolean;
    /** Last-applied per-mod config, for modConfig drift in the apply plan. */
    appliedModConfig: LoadoutModConfig;
  };
}) {
  // Local draft of the loadout. Edits stay client-side until the
  // operator hits Save; the dirty/clean indicator reads off this.
  const [name, setName] = React.useState(loadout.name);
  const [description, setDescription] = React.useState(
    loadout.description ?? "",
  );
  const [worldName, setWorldName] = React.useState(loadout.worldName);
  const [env, setEnv] = React.useState<Record<string, string>>(() => ({
    ...loadout.env,
  }));

  const [pending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const [warnings, setWarnings] = React.useState<string[]>([]);
  const router = useRouter();

  const dirty =
    name.trim() !== loadout.name ||
    (description.trim() || null) !== loadout.description ||
    worldName.trim() !== loadout.worldName ||
    !envEqual(env, loadout.env);

  // Modrinth search target follows the loadout's own TYPE/VERSION
  // overrides, falling back to the live container. Lets a Fabric
  // loadout search Fabric mods even when the live container runs Paper.
  const editorTarget = React.useMemo(() => {
    const loader =
      (env.TYPE ? getLoaderByType(env.TYPE) : undefined) ??
      SERVER_LOADERS.find((l) => l.id === liveTarget.loaderId) ??
      SERVER_LOADERS[1]!; // paper fallback
    const mcVersion = (env.VERSION ?? "").trim() || liveTarget.mcVersion;
    return { loader, mcVersion };
  }, [env.TYPE, env.VERSION, liveTarget.loaderId, liveTarget.mcVersion]);

  const envToSave = React.useMemo(() => {
    const next = { ...env };
    if (!next.TYPE?.trim()) next.TYPE = editorTarget.loader.type;
    if (!next.VERSION?.trim()) next.VERSION = editorTarget.mcVersion;
    return next;
  }, [env, editorTarget.loader.type, editorTarget.mcVersion]);

  const validationErrors = React.useMemo(
    () =>
      validateLoadoutDraft({
        name,
        worldName,
        env: envToSave,
        loader: editorTarget.loader,
        // Mods + config are edited on the Mods page now; carry the saved
        // (already-valid) config through the draft validation unchanged.
        modConfig: loadout.modConfig,
      }),
    [name, worldName, envToSave, editorTarget.loader, loadout.modConfig],
  );

  function handleSave() {
    setError(null);
    setWarnings([]);
    if (validationErrors.length > 0) {
      setError(validationErrors[0] ?? "Fix the loadout before saving.");
      return;
    }
    startTransition(async () => {
      const result = await saveLoadout({
        id: loadout.id,
        name,
        description: description.trim() ? description : null,
        worldName,
        env: envToSave,
        // Mods + config + client pack are owned by the Mods page now. Carry the
        // saved server-mod set forward (the field is required) and OMIT the
        // optional mod/config/pack fields so an env/world/name save here never
        // clobbers an edit made over there.
        modsEnv: loadout.modsEnv,
      });
      if (result.ok) {
        // Sync the draft with what was actually saved: the materialised pins
        // land in `loadout.env` after the refresh, and a draft still missing
        // them would read as dirty forever.
        setEnv(envToSave);
        setWarnings(result.warnings ?? []);
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  }

  // The apply plan for the SAVED loadout (apply reconciles saved state, not
  // the local draft): what `lifecycle.recreate` would change right now. Drives
  // the save bar's "N changes to apply" + inline Apply. Quiet when the
  // container can't be inspected — no plan against a server we can't see.
  const applyPlan = React.useMemo(() => {
    if (!isActive || !current.containerAvailable) return [];
    return computeApplyPlan(
      {
        env: loadout.env,
        worldName: loadout.worldName,
        modsEnv: loadout.modsEnv,
        modConfig: loadout.modConfig,
      },
      current.managedEnv,
      current.liveEnv,
      current.appliedModConfig,
    );
  }, [
    isActive,
    current,
    loadout.env,
    loadout.worldName,
    loadout.modsEnv,
    loadout.modConfig,
  ]);

  return (
    <TooltipProvider delayDuration={200}>
      <div className="space-y-6">
        <SaveBar
          dirty={dirty}
          pending={pending}
          error={error}
          warnings={warnings}
          onSave={handleSave}
          isActive={isActive}
          appliedInSync={appliedInSync}
          containerAvailable={current.containerAvailable}
          applyPlan={applyPlan}
          loadoutName={loadout.name}
          validationErrors={validationErrors}
        />

        <Card>
          <CardHeader>
            <CardTitle className="inline-flex items-center gap-2">
              <TypeIcon className="size-4 text-text-faint" aria-hidden />
              Identity
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name" htmlFor="loadout-edit-name">
                <Input
                  id="loadout-edit-name"
                  value={name}
                  maxLength={80}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Field
                label="Description"
                htmlFor="loadout-edit-description"
                hint="Optional."
              >
                <Textarea
                  id="loadout-edit-description"
                  value={description}
                  maxLength={500}
                  rows={2}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </Field>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="inline-flex items-center gap-2">
              <Package className="size-4 text-text-faint" aria-hidden />
              Loader
            </CardTitle>
          </CardHeader>
          <CardContent>
            <LoaderSection
              env={env}
              onChange={setEnv}
              liveLoaderId={liveTarget.loaderId}
              liveMcVersion={liveTarget.mcVersion}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="inline-flex items-center gap-2">
              <Globe2 className="size-4 text-text-faint" aria-hidden />
              World
            </CardTitle>
          </CardHeader>
          <CardContent>
            <WorldSection
              worlds={worlds}
              value={worldName}
              onChange={setWorldName}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="inline-flex items-center gap-2">
              <Sliders className="size-4 text-text-faint" aria-hidden />
              Server config
            </CardTitle>
          </CardHeader>
          <CardContent>
            <EnvSection
              env={env}
              onChange={setEnv}
              mcVersion={editorTarget.mcVersion}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="inline-flex items-center gap-2">
              <Boxes className="size-4 text-text-faint" aria-hidden />
              Mods &amp; client pack
            </CardTitle>
            <CardDescription>
              Server mods, per-mod config, and the client pack live on the Mods
              page now — pick this loadout there to curate them. Changes still
              belong to this loadout; saving there updates it.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline">
              <Link href={`/admin/server/mods?loadout=${loadout.id}`}>
                <Boxes className="size-4" aria-hidden />
                Manage mods for {loadout.name}
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    </TooltipProvider>
  );
}

function SaveBar({
  dirty,
  pending,
  error,
  warnings,
  onSave,
  isActive,
  appliedInSync,
  containerAvailable,
  applyPlan,
  loadoutName,
  validationErrors,
}: {
  dirty: boolean;
  pending: boolean;
  error: string | null;
  /** Apply-time heads-ups from the last save (e.g. a blocked downgrade). */
  warnings: string[];
  onSave: () => void;
  isActive: boolean;
  appliedInSync: boolean;
  containerAvailable: boolean;
  applyPlan: { key: string; from: string; to: string }[];
  loadoutName: string;
  validationErrors: string[];
}) {
  // "Live · in sync" only when the saved loadout is actually what the server
  // runs. A saved-but-unapplied edit (or an out-of-band container change)
  // must say so — claiming "in sync" here is how a Fabric loadout reads as
  // applied while the server still runs Paper.
  const planSummary =
    applyPlan.length > 0
      ? `${applyPlan.length} ${applyPlan.length === 1 ? "change" : "changes"} to apply: ${applyPlan
          .slice(0, 4)
          .map((p) => p.key)
          .join(", ")}${applyPlan.length > 4 ? ", …" : ""}`
      : null;
  // No live claim against a server nobody can inspect: "Live · in sync" is
  // only honest when the container answered the last inspect.
  const label = dirty
    ? "Unsaved changes"
    : isActive
      ? !containerAvailable
        ? "Saved · server unreachable"
        : appliedInSync
          ? "Live · in sync"
          : (planSummary ?? "Saved · not applied")
      : "Saved";
  // Offer the inline Apply once the draft is saved and the saved state
  // differs from what's running — no detour to the library page.
  const showApply =
    isActive && !dirty && !appliedInSync && validationErrors.length === 0;
  return (
    <div className="sticky top-16 z-20 -mx-1 rounded-block border border-border-strong bg-card/90 px-3 py-2 shadow-(--shadow-block-md) backdrop-blur">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-2 font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
            <Layers className="size-3.5" aria-hidden />
            {label}
          </div>
          {error ? (
            <p className="mt-1 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          {warnings.map((warning) => (
            <p key={warning} className="mt-1 text-sm text-warning" role="alert">
              {warning}
            </p>
          ))}
          {validationErrors.map((message) => (
            <p
              key={message}
              className="mt-1 text-sm text-destructive"
              role="alert"
            >
              {message}
            </p>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {showApply ? <ApplyLoadoutButton name={loadoutName} /> : null}
          <Button
            type="button"
            variant="primary"
            disabled={pending || !dirty || validationErrors.length > 0}
            onClick={onSave}
          >
            {pending ? (
              <Loader2 className="size-4 animate-(--animate-block-spin)" />
            ) : (
              <Save className="size-4" />
            )}
            {pending ? "Saving..." : dirty ? "Save" : "Saved"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function envEqual(
  a: Record<string, string>,
  b: Record<string, string>,
): boolean {
  // Normalise both sides: empty values count as "unset"; key order
  // shouldn't matter. Mirrors the same compaction `buildLoadout` does
  // before persisting.
  const norm = (env: Record<string, string>) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(env)) {
      if (v === "") continue;
      out[k.trim()] = v;
    }
    return out;
  };
  const na = norm(a);
  const nb = norm(b);
  const keys = new Set([...Object.keys(na), ...Object.keys(nb)]);
  for (const k of keys) {
    if (na[k] !== nb[k]) return false;
  }
  return true;
}

function validateLoadoutDraft({
  name,
  worldName,
  env,
  loader,
  modConfig,
}: {
  name: string;
  worldName: string;
  env: Record<string, string>;
  loader: ServerLoader;
  modConfig: LoadoutModConfig;
}): string[] {
  const errors: string[] = [];
  if (!name.trim()) errors.push("Name is required.");
  const trimmedWorld = worldName.trim();
  if (!trimmedWorld) {
    errors.push("World is required.");
  } else if (!/^[a-z0-9_-]+$/.test(trimmedWorld)) {
    errors.push("World must use lowercase letters, digits, _, or -.");
  }

  // Same gate admin-rpc applies before these become real fs paths: catch an
  // unsafe path (or an over-long value) here so Save is blocked with a reason.
  try {
    sanitizeLoadoutModConfig(modConfig);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : "Invalid mod config.");
  }

  if (loader.versionEnvKey) {
    const error = loaderVersionCompatibilityError({
      loader,
      mcVersion: env.VERSION,
      loaderVersion: env[loader.versionEnvKey] ?? "",
    });
    if (error) errors.push(error);
  }

  return errors;
}
