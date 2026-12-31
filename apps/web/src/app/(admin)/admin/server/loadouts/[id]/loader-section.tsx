"use client";

import * as React from "react";
import { CircleDot, Slash } from "lucide-react";

import {
  LOADER_VERSION_ENV_KEYS,
  SERVER_LOADERS,
  getLoaderByType,
  loaderRuntime,
  loaderVersionCompatibilityError,
  type ServerLoader,
} from "@beacon/shared/server-loader";

import { Badge } from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

import { MinecraftVersionInput } from "@/components/minecraft-version-input";

const KIND_TONE: Record<
  ServerLoader["kind"],
  React.ComponentProps<typeof Badge>["tone"]
> = {
  plugin: "primary",
  mod: "diamond",
  vanilla: "muted",
  native: "warning",
};

const KIND_LABEL: Record<ServerLoader["kind"], string> = {
  plugin: "Plugin loader",
  mod: "Mod loader",
  vanilla: "Vanilla",
  native: "Native server",
};

const FALLBACK_LOADER = SERVER_LOADERS[1]!; // paper

export function LoaderSection({
  env,
  onChange,
  liveLoaderId,
  liveMcVersion,
}: {
  env: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
  liveLoaderId: string;
  liveMcVersion: string;
}) {
  // Resolved current loader from the loadout's own TYPE override.
  // Falling back to the live container's loader keeps a fresh blank
  // loadout pointing at something sensible.
  const loader =
    (env.TYPE ? getLoaderByType(env.TYPE) : undefined) ??
    SERVER_LOADERS.find((l) => l.id === liveLoaderId) ??
    FALLBACK_LOADER;
  // A runtime that serves one Minecraft version (Pumpkin) pins it.
  const fixedMcVersion = loaderRuntime(loader).fixedMinecraftVersion;
  const mcVersion = fixedMcVersion ?? env.VERSION ?? liveMcVersion;
  const loaderVersion = loader.versionEnvKey
    ? env[loader.versionEnvKey] ?? ""
    : "";
  const loaderVersionError = loader.versionEnvKey
    ? loaderVersionCompatibilityError({
        loader,
        mcVersion,
        loaderVersion,
      })
    : null;

  function setLoader(typeValue: string) {
    const next = getLoaderByType(typeValue) ?? FALLBACK_LOADER;
    const merged: Record<string, string> = { ...env, TYPE: next.type };
    const fixed = loaderRuntime(next).fixedMinecraftVersion;
    if (fixed) merged.VERSION = fixed;
    // Clear any other loader's version key — leaving a stale
    // FORGE_VERSION on a Fabric loadout would fail validateEnvOverrides.
    for (const key of LOADER_VERSION_ENV_KEYS) {
      if (key !== next.versionEnvKey) delete merged[key];
    }
    onChange(merged);
  }

  function setMcVersion(value: string) {
    const next = { ...env };
    if (value.trim()) next.VERSION = value.trim();
    else delete next.VERSION;
    onChange(next);
  }

  function setLoaderVersion(value: string) {
    if (!loader.versionEnvKey) return;
    const next = { ...env };
    if (value.trim()) next[loader.versionEnvKey] = value.trim();
    else delete next[loader.versionEnvKey];
    onChange(next);
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Loader" htmlFor="loadout-loader">
          <NativeSelect
            id="loadout-loader"
            value={loader.type}
            onChange={(e) => setLoader(e.target.value)}
          >
            {SERVER_LOADERS.map((l) => (
              <option key={l.id} value={l.type}>
                {l.label}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field
          label="Minecraft version"
          htmlFor="loadout-mc-version"
          hint={
            fixedMcVersion
              ? `${loader.label} runs ${fixedMcVersion} only.`
              : undefined
          }
        >
          <MinecraftVersionInput
            id="loadout-mc-version"
            loaderId={loader.id}
            value={mcVersion}
            disabled={fixedMcVersion !== null}
            maxLength={16}
            onValueChange={setMcVersion}
            placeholder={liveMcVersion}
          />
        </Field>
        {loader.versionEnvKey ? (
          <Field
            label={`${loader.label} version`}
            htmlFor="loadout-loader-version"
            hint={`Optional. Pins ${loader.versionEnvKey}.`}
            error={loaderVersionError}
          >
            <Input
              id="loadout-loader-version"
              value={loaderVersion}
              maxLength={32}
              onChange={(e) => setLoaderVersion(e.target.value)}
              placeholder="latest"
              spellCheck={false}
              aria-invalid={loaderVersionError ? true : undefined}
              className="font-mono"
            />
          </Field>
        ) : null}
      </div>

      <SummaryChip loader={loader} mcVersion={mcVersion} />
    </div>
  );
}

function SummaryChip({
  loader,
  mcVersion,
}: {
  loader: ServerLoader;
  mcVersion: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-block border border-border bg-muted/20 px-3 py-2 text-xs text-text-secondary",
      )}
    >
      <span className="inline-flex items-center gap-1.5 font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
        {loader.kind === "vanilla" ? (
          <Slash className="size-3.5" aria-hidden />
        ) : (
          <CircleDot className="size-3.5" aria-hidden />
        )}
        Activates as
      </span>
      <code className="font-mono text-foreground">
        {loader.label} {mcVersion || "—"}
      </code>
      <Badge tone={KIND_TONE[loader.kind]} size="sm">
        {KIND_LABEL[loader.kind]}
      </Badge>
      {loader.installDir ? (
        <span className="text-text-faint">/data/{loader.installDir}</span>
      ) : null}
    </div>
  );
}
