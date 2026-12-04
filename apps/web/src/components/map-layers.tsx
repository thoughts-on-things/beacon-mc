"use client";

import * as React from "react";

import { cn } from "@thoughts-on-things/beacon-ui";

// Map overlay toggles, grouped as their own toolbar pod so a layer like the
// biome overlay is one prominent click rather than buried in settings. Renders
// a vertical stack of toggle buttons from `layers`, so adding a future overlay
// (structures, claims, heatmaps, …) is just another entry — no new chrome.

export interface MapLayerToggle {
  key: string;
  label: string;
  icon: React.ReactNode;
  active: boolean;
  onToggle: () => void;
}

interface Props {
  layers: MapLayerToggle[];
  ready: boolean;
}

export function MapLayers({ layers, ready }: Props) {
  if (layers.length === 0) return null;
  return (
    <div
      aria-label="Map layers"
      className={cn(
        "pointer-events-auto flex flex-col overflow-hidden rounded-block border-2 border-border-strong",
        "bg-card/85 shadow-(--shadow-block-md) backdrop-blur-md",
        "transition-opacity duration-(--duration-slow)",
        ready ? "opacity-100" : "opacity-0",
      )}
    >
      {layers.map((layer) => (
        <button
          key={layer.key}
          type="button"
          title={layer.active ? `${layer.label} (on)` : layer.label}
          aria-label={layer.label}
          aria-pressed={layer.active}
          disabled={!ready}
          onClick={layer.onToggle}
          className={cn(
            "relative flex h-9 w-9 items-center justify-center transition-colors duration-(--duration-fast)",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card",
            "disabled:cursor-not-allowed disabled:opacity-40",
            layer.active
              ? "bg-primary/25 text-foreground"
              : "text-text-secondary hover:bg-white/5 hover:text-foreground",
          )}
        >
          {layer.icon}
          {layer.active ? (
            <span
              aria-hidden
              className="absolute right-1 top-1 size-1.5 rounded-full bg-primary shadow-(--shadow-block-sm)"
            />
          ) : null}
        </button>
      ))}
    </div>
  );
}
