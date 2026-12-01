import { useState } from "react";

import { clientModKey, type ClientModEntry } from "@beacon/shared/client-pack";

import { formatBytes } from "../lib/format";
import type { ModCompatibilityResult } from "../lib/mod-compatibility";
import type { ModUpdatePolicy } from "../lib/settings";
import { Icon } from "./icons";

/**
 * The actual mods a loadout's client pack installs — name, icon, the operator's
 * reason note, and per-mod size. Surfaced so a player can SEE what they're about
 * to install (the Confirm screen previously showed only an aggregate count).
 *
 * Required mods are the pack's baseline (no tag); optional extras (shaders,
 * minimaps, …) get an "Optional" tag. The list is already trust-validated
 * upstream (`validateClientPack`), so every entry here is a real, allowed mod.
 *
 * When `onToggle` is supplied (the per-server sheet), each OPTIONAL mod gets a
 * switch so the player can opt out of it; required mods are never toggleable.
 * Without `onToggle` the list is a read-only preview (the install Confirm).
 */
export function ModList({
  mods,
  disabledKeys,
  onToggle,
  compatibility,
  versionOverrides,
  versionPolicy,
  onVersionChange,
  onRemove,
}: {
  mods: ClientModEntry[];
  /** Stable keys (`clientModKey`) of optional mods currently turned OFF. */
  disabledKeys?: ReadonlySet<string>;
  /** Toggle an optional mod on/off. Omit for a read-only list. */
  onToggle?: (key: string, enabled: boolean) => void;
  compatibility?: ReadonlyMap<string, ModCompatibilityResult>;
  versionOverrides?: Readonly<Record<string, string>>;
  versionPolicy?: ModUpdatePolicy;
  onVersionChange?: (key: string, choice: string | null) => void;
  /** Optional remove action, used for player-owned add-ons only. */
  onRemove?: (key: string) => void;
}) {
  return (
    <ul className="modlist" aria-label="Mods in this loadout">
      {mods.map((mod) => {
        const key = clientModKey(mod);
        const togglable = Boolean(onToggle) && !mod.required;
        const enabled = togglable ? !disabledKeys?.has(key) : true;
        const compat = compatibility?.get(key);
        const versionChoice = versionOverrides?.[key] ?? "";
        return (
          <li
            className={"modrow" + (togglable && !enabled ? " is-off" : "")}
            key={mod.projectId || mod.slug || mod.fileName}
          >
            <ModIcon url={mod.iconUrl} name={mod.title} />
            <div className="modrow-main">
              <div className="modrow-head">
                <span className="modrow-name" title={mod.title}>
                  {mod.title}
                </span>
                {!mod.required && !togglable ? (
                  <span className="modrow-tag">Optional</span>
                ) : null}
                <span className="modrow-size">{formatBytes(mod.fileSizeBytes)}</span>
              </div>
              {mod.reason ? (
                <span className="modrow-reason" title={mod.reason}>
                  {mod.reason}
                </span>
              ) : null}
              {compat?.detail ? (
                <span className={compat.status === "incompatible" ? "modrow-compat bad" : "modrow-compat"}>
                  {compat.detail}
                </span>
              ) : compat && compat.selected?.versionNumber !== mod.versionNumber ? (
                <span className="modrow-compat">
                  Will use {compat.selected?.versionNumber}
                </span>
              ) : null}
            </div>
            {onVersionChange && compat ? (
              <VersionSelect
                mod={mod}
                result={compat}
                value={versionChoice}
                policy={versionPolicy ?? "compatible"}
                onChange={(choice) => onVersionChange(key, choice)}
              />
            ) : null}
            {togglable ? (
              <ModSwitch
                label={mod.title}
                checked={enabled}
                onChange={(next) => onToggle?.(key, next)}
              />
            ) : null}
            {onRemove ? (
              <button
                className="modrow-remove"
                onClick={() => onRemove(key)}
                aria-label={`Remove ${mod.title}`}
                title={`Remove ${mod.title}`}
              >
                <Icon.x width={14} height={14} />
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function VersionSelect({
  mod,
  result,
  value,
  policy,
  onChange,
}: {
  mod: ClientModEntry;
  result: ModCompatibilityResult;
  value: string;
  policy: ModUpdatePolicy;
  onChange: (choice: string | null) => void;
}) {
  const automatic =
    policy === "latest" ? "Automatic · latest" :
      policy === "loadout" ? "Automatic · loadout" : "Automatic · compatible";
  return (
    <div className="modrow-version">
      <span className={`modrow-status is-${result.status}`}>
        {statusLabel(result.status)}
      </span>
      <select
        aria-label={`Version for ${mod.title}`}
        value={value}
        onChange={(event) => onChange(event.target.value || null)}
      >
        <option value="">
          {result.versions.length === 0 ? "No compatible versions" : automatic}
        </option>
        <option value="loadout">Loadout · {mod.versionNumber || mod.versionId}</option>
        {result.versions.map((candidate) => (
          <option key={candidate.entry.versionId} value={candidate.entry.versionId}>
            {candidate.entry.versionNumber || candidate.entry.versionId}
            {candidate.versionType === "release" ? "" : ` · ${candidate.versionType}`}
          </option>
        ))}
      </select>
    </div>
  );
}

function statusLabel(status: ModCompatibilityResult["status"]): string {
  switch (status) {
    case "repaired": return "Compatible build";
    case "updated": return "Update ready";
    case "pinned": return "Pinned";
    case "loadout": return "Loadout";
    case "incompatible": return "Needs attention";
    case "unchecked": return "Not checked";
    default: return "Compatible";
  }
}

/** A mod's Modrinth icon, pixel-crisp for block textures; a package glyph when
 *  the project has no icon or the CDN image fails to load. */
function ModIcon({ url, name }: { url: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  if (!url || failed) {
    return (
      <span className="modrow-ico is-fallback" aria-hidden>
        <Icon.package width={16} height={16} />
      </span>
    );
  }
  return (
    <img
      className="modrow-ico"
      src={url}
      alt={`${name} icon`}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

/** A small on/off switch for an optional mod. Native checkbox under the hood so
 *  it's keyboard- and screen-reader-accessible; the visual track is CSS. */
function ModSwitch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="modrow-switch" title={checked ? "Installed" : "Skipped"}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={`Install ${label}`}
      />
      <span className="modrow-switch-track" aria-hidden>
        <span className="modrow-switch-thumb" />
      </span>
    </label>
  );
}
