"use client";

// The performance console's panels. Every chart is fed real telemetry from the
// metrics sampler; metrics the architecture deliberately can't reach (JVM
// heap/GC, per-tick profiling, chunk/entity counts, live MC console) render an
// honest gated note instead of a fabricated chart — a monitoring tool must not
// invent numbers.

import * as React from "react";
import { ManagedSettingLink, managedPanelStyle } from "@/components/managed-settings";
import Link from "next/link";
import {
  Activity,
  Archive,
  CircleHelp,
  Cpu,
  Flame,
  Gauge,
  HardDrive,
  type LucideIcon,
  MemoryStick,
  Moon,
  Users,
} from "lucide-react";
import type {
  MetricSample,
  WorldLoadSnapshot,
} from "@beacon/shared/server-metrics";
import type {
  ContainerHealthState,
  MemoryBudget,
  ServerPerformance,
} from "@beacon/shared/server-performance";
import { Badge, cn, StatusDot } from "@thoughts-on-things/beacon-ui";
import {
  fmt,
  MiniSpark,
  RadialDial,
  relTime,
  SegMeter,
  StreamChart,
  uptime,
} from "./charts";
import type {
  DiskUsage,
  SnapshotList,
  SparkProfileResult,
  SparkStatus,
} from "../_data";
import type { IncidentItem } from "./incidents";
import { C } from "./palette";

/* ── shared metric accents: see palette.ts for the token mapping ────────── */
export { C } from "./palette";

type Sample = MetricSample;
const col = (s: Sample[], key: keyof Sample) => s.map((x) => x[key] as number | null);
const points = (s: Sample[], key: keyof Sample) =>
  s.map((x) => ({ t: x.t, v: x[key] as number | null }));

function healthDotTone(
  h: ContainerHealthState | null,
): "online" | "warning" | "offline" | "neutral" {
  if (h === "healthy") return "online";
  if (h === "starting") return "warning";
  if (h === "unhealthy") return "offline";
  return "neutral";
}
function healthText(h: ContainerHealthState | null): string {
  switch (h) {
    case "healthy":
      return "healthcheck ok";
    case "starting":
      return "starting";
    case "unhealthy":
      return "unhealthy";
    case "none":
      return "no healthcheck";
    default:
      return "health unknown";
  }
}

function budgetDiffTone(
  actual: number | null,
  expected: number | null,
): "neutral" | "success" | "warning" {
  if (actual == null || expected == null) return "neutral";
  const diff = Math.abs(actual - expected);
  return diff <= expected * 0.03 ? "success" : "warning";
}

function pressureColor(fraction: number | null): string {
  if (fraction == null) return C.faint;
  if (fraction >= 0.9) return C.danger;
  if (fraction >= 0.75) return C.warn;
  return C.accent;
}

type UsableFilesystem = {
  path: string | null;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  availableBytes: number;
  usedFraction: number;
  computedAt: number;
};

type StorageFilesystem = UsableFilesystem & {
  scope: "data" | "backups" | "shared" | "local";
  label: string;
};

function usableFilesystem(
  host: NonNullable<DiskUsage>["host"] | null | undefined,
): UsableFilesystem | null {
  if (
    !host?.available ||
    host.totalBytes == null ||
    host.usedBytes == null ||
    host.freeBytes == null ||
    host.availableBytes == null ||
    host.usedFraction == null
  ) {
    return null;
  }
  return {
    path: host.path,
    totalBytes: host.totalBytes,
    usedBytes: host.usedBytes,
    freeBytes: host.freeBytes,
    availableBytes: host.availableBytes,
    usedFraction: host.usedFraction,
    computedAt: host.computedAt,
  };
}

function sameFilesystem(a: UsableFilesystem | null, b: UsableFilesystem | null): boolean {
  return (
    a != null &&
    b != null &&
    a.totalBytes === b.totalBytes &&
    a.freeBytes === b.freeBytes &&
    a.availableBytes === b.availableBytes
  );
}

function hostDisk(disk: DiskUsage): StorageFilesystem | null {
  const data = usableFilesystem(disk?.filesystems?.data ?? null);
  const backups = usableFilesystem(disk?.filesystems?.backups ?? null);
  const fallback = usableFilesystem(disk?.host ?? null);

  if (sameFilesystem(data, backups)) {
    return { ...data!, scope: "shared", label: "Host filesystem" };
  }

  const candidates: StorageFilesystem[] = [];
  if (data) candidates.push({ ...data, scope: "data", label: "Data filesystem" });
  if (backups) candidates.push({ ...backups, scope: "backups", label: "Backup filesystem" });
  if (candidates.length === 0) {
    return fallback ? { ...fallback, scope: "local", label: "Host filesystem" } : null;
  }

  return candidates.reduce((best, item) => {
    if (item.usedFraction > best.usedFraction) return item;
    if (item.usedFraction < best.usedFraction) return best;
    return item.availableBytes < best.availableBytes ? item : best;
  });
}

function snapshotLogicalBytes(snapshot: NonNullable<SnapshotList>["snapshots"][number]): number {
  return snapshot.manifest.world?.sizeBytes ?? snapshot.archiveBytes ?? 0;
}

function summarizeSnapshots(snapshots: SnapshotList) {
  const items = snapshots?.snapshots ?? [];
  let logicalBytes = 0;
  let fullCount = 0;
  let resticCount = 0;
  let knownDeltaBytes = 0;
  let hasKnownDelta = false;

  for (const item of items) {
    const world = item.manifest.world;
    if (!world) continue;
    fullCount += 1;
    logicalBytes += snapshotLogicalBytes(item);
    if (world.engine === "restic") {
      resticCount += 1;
      if (world.deltaBytes != null) {
        knownDeltaBytes += world.deltaBytes;
        hasKnownDelta = true;
      }
    }
  }

  return {
    count: items.length,
    fullCount,
    resticCount,
    logicalBytes,
    deltaBytes: hasKnownDelta ? knownDeltaBytes : null,
  };
}

/* ── MetricPanel — the blocky panel shell (design `.panel`) ────────────── */
export function MetricPanel({
  index,
  title,
  accent = C.accent,
  sub,
  right,
  tone,
  children,
  className,
}: {
  index?: string;
  title: string;
  accent?: string;
  sub?: React.ReactNode;
  right?: React.ReactNode;
  tone?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "flex flex-col overflow-hidden rounded-block border border-border-strong bg-card p-4 shadow-(--shadow-block-md)",
        className,
      )}
    >
      <header className="mb-3 flex items-center gap-2">
        {index && (
          <span className="font-mono text-2xs" style={{ color: accent }}>
            {index}
          </span>
        )}
        <h2 className="flex items-center gap-2 font-display text-sm text-foreground">
          {title}
          {tone && (
            <span
              className="size-[7px] rounded-[1px]"
              style={{ background: tone, boxShadow: `0 0 8px ${tone}` }}
            />
          )}
        </h2>
        <span className="h-px flex-1 bg-border-strong/60" />
        {sub && <span className="font-mono text-2xs text-text-faint">{sub}</span>}
        {right}
      </header>
      <div className="flex flex-1 flex-col gap-3">{children}</div>
    </section>
  );
}

/* ── GateNote — honest "not available here" panel body ─────────────────── */
export function GateNote({
  icon: Icon = CircleHelp,
  title,
  children,
}: {
  icon?: LucideIcon;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 rounded-block border border-dashed border-border-strong bg-muted/20 px-4 py-5">
      <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-text-faint" />
      <div>
        <p className="font-display text-sm text-foreground">{title}</p>
        <p className="mt-1 text-xs leading-relaxed text-text-muted">{children}</p>
      </div>
    </div>
  );
}

/* ── VitalTile — one HUD vital with spark + meter ──────────────────────── */
function VitalTile({
  label,
  value,
  unit,
  sub,
  accent,
  danger,
  icon: Icon,
  meter,
  spark,
}: {
  label: string;
  value: React.ReactNode;
  unit?: string;
  sub?: string;
  accent: string;
  danger?: boolean;
  icon: LucideIcon;
  meter?: React.ReactNode;
  spark?: React.ReactNode;
}) {
  return (
    <div className="relative overflow-hidden rounded-block border border-border-strong bg-card p-4 shadow-(--shadow-block-md)">
      <span className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/10 to-transparent" />
      <div className="mb-2 flex items-center gap-1.5">
        <Icon aria-hidden className="size-3.5" style={{ color: danger ? C.danger : accent }} />
        <span className="font-mono text-2xs tracking-[0.07em] text-text-muted">{label}</span>
        <span className="flex-1" />
        {sub && <span className="font-mono text-2xs text-text-faint">{sub}</span>}
      </div>
      <div className="flex items-baseline gap-1.5">
        <span
          className="font-display text-3xl leading-none tabular-nums"
          style={{
            color: danger ? C.danger : "var(--text-primary)",
            textShadow: `0 0 16px ${(danger ? C.danger : accent)}33`,
          }}
        >
          {value}
        </span>
        {unit && <span className="font-mono text-2xs text-text-muted">{unit}</span>}
      </div>
      {meter && <div className="mt-2.5">{meter}</div>}
      {spark && <div className="mt-2 opacity-90">{spark}</div>}
    </div>
  );
}

function CapacityTrace({
  fraction,
  accent,
}: {
  fraction: number | null;
  accent: string;
}) {
  if (fraction == null) return <div style={{ height: 30 }} />;
  return (
    <div className="relative h-[30px] overflow-hidden rounded-block border border-border-strong bg-secondary/30 shadow-(--shadow-bevel)">
      <span
        aria-hidden
        className="absolute inset-y-0 left-0 overflow-hidden rounded-[1px] transition-[width] duration-(--duration-slow) ease-(--ease-emphasized)"
        style={{
          width: `${Math.max(3, Math.min(100, fraction * 100))}%`,
          background: accent,
          boxShadow: `inset 0 1px 0 rgba(255,255,255,.22), 0 0 12px ${accent}66`,
        }}
      >
        <span className="absolute inset-y-0 left-0 w-1/2 animate-(--animate-pixel-shimmer) bg-white/20" />
      </span>
      <span className="absolute inset-y-0 right-0 w-px bg-white/12" />
    </div>
  );
}

/* ── HeroVitals — TPS dial + 2×2 vital grid ────────────────────────────── */
export function HeroVitals({
  current,
  recent,
  tpsSupported,
  loaderLabel,
  perf,
  disk,
}: {
  current: Sample;
  recent: Sample[];
  tpsSupported: boolean;
  loaderLabel: string;
  perf: ServerPerformance | null;
  disk: DiskUsage;
}) {
  const tps = current.tps1;
  const mspt = current.msptAvg;
  const memPct =
    current.memUsedBytes != null && current.memLimitBytes
      ? current.memUsedBytes / current.memLimitBytes
      : null;
  // CPU is all-cores; scale danger + meter to the host's core count so a
  // healthy multi-core load doesn't read as maxed (see CpuPanel).
  const cores = perf?.resources.onlineCpus ?? null;
  const cpu = current.cpuPercent;
  const cpuHostFrac = cpu != null && cores && cores > 0 ? cpu / (cores * 100) : null;
  const cpuDanger = cpuHostFrac != null ? cpuHostFrac > 0.85 : cpu != null && cpu > 90;
  const diskHost = hostDisk(disk);
  const diskFrac = diskHost?.usedFraction ?? null;
  const diskTone = pressureColor(diskFrac);
  const tpsWord =
    tps == null
      ? "—"
      : tps >= 19.5
        ? "Locked at 20"
        : tps >= 18
          ? "Healthy"
          : tps >= 15
            ? "Degraded"
            : "Lagging";
  const tpsColor = tps == null ? C.faint : tps >= 18 ? C.accent : tps >= 15 ? C.warn : C.danger;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(240px,0.85fr)_minmax(0,2fr)]">
      {/* TPS dial */}
      <div className="relative overflow-hidden rounded-block border border-border-strong bg-card p-5 shadow-(--shadow-block-md)">
        <span className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-(--accent)/30 to-transparent" />
        <span className="font-mono text-2xs tracking-[0.08em] text-text-muted">
          Ticks / second
        </span>
        {perf?.sleeping ? (
          <div className="mt-3">
            <GateNote icon={Moon} title="Server sleeping">
              The empty world is paused, so tick telemetry is resting too.
              Metrics resume automatically when a player or admin action wakes
              the server.
            </GateNote>
          </div>
        ) : tpsSupported && tps != null ? (
          <>
            <div className="relative mt-2 grid place-items-center">
              <RadialDial value={tps} max={20} accent={C.accent} size={160} />
              <div className="absolute inset-0 flex flex-col items-center justify-center pt-3.5">
                <span
                  className="font-display text-5xl leading-none tabular-nums"
                  style={{ color: tpsColor, textShadow: `0 0 24px ${tpsColor}55` }}
                >
                  {tps.toFixed(1)}
                </span>
                <span className="mt-1 font-mono text-2xs tracking-[0.06em]" style={{ color: tpsColor }}>
                  {tpsWord}
                </span>
              </div>
            </div>
            <div className="mt-1 flex justify-between font-mono text-2xs text-text-faint">
              <span>0</span>
              <span>target 20.0</span>
            </div>
          </>
        ) : (
          <div className="mt-3">
            <GateNote icon={Gauge} title="Tick rate needs Paper">
              {loaderLabel ? `This server runs ${loaderLabel}, which ` : "This loader "}
              doesn&apos;t
              expose Paper&apos;s <code className="font-mono">/tps</code>. CPU, memory, players, and
              network below are still live.
            </GateNote>
          </div>
        )}
        {perf && (
          <div className="mt-3 flex items-center justify-between border-t border-border-strong/50 pt-2.5 font-mono text-2xs text-text-faint">
            <span>
              uptime{" "}
              <span className="text-text-secondary">
                {perf.uptimeSeconds != null ? uptime(perf.uptimeSeconds) : "—"}
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <StatusDot tone={healthDotTone(perf.containerHealth)} size="xs" />
              {healthText(perf.containerHealth)}
            </span>
          </div>
        )}
      </div>

      {/* Resource vitals */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <VitalTile
          label="MSPT"
          icon={Activity}
          accent={C.accent}
          danger={mspt != null && mspt > 50}
          value={mspt != null ? mspt.toFixed(1) : "—"}
          unit="ms"
          sub="budget 50"
          meter={mspt != null && <SegMeter value={mspt} max={100} warnAt={0.5} dangerAt={0.5} />}
          spark={<MiniSpark data={col(recent, "msptAvg")} danger={mspt != null && mspt > 50} />}
        />
        <VitalTile
          label="Players"
          icon={Users}
          accent={C.accent}
          value={current.playersOnline ?? "—"}
          unit={current.playersMax != null ? `/ ${current.playersMax}` : undefined}
          sub="online"
          meter={
            current.playersOnline != null && current.playersMax ? (
              <SegMeter value={current.playersOnline} max={current.playersMax} warnAt={0.85} dangerAt={0.95} />
            ) : undefined
          }
          spark={<MiniSpark data={col(recent, "playersOnline")} />}
        />
        <VitalTile
          label="CPU"
          icon={Cpu}
          accent={C.gold}
          danger={cpuDanger}
          value={cpu != null ? cpu.toFixed(0) : "—"}
          unit="%"
          sub={cores ? `${cores} cores` : undefined}
          meter={
            cpu != null && (
              <SegMeter
                value={cpu}
                max={cores && cores > 0 ? cores * 100 : 100}
                accent={C.gold}
                warnAt={0.7}
                dangerAt={0.85}
              />
            )
          }
          spark={
            <MiniSpark data={col(recent, "cpuPercent")} accent={C.gold} danger={cpuDanger} />
          }
        />
        <VitalTile
          label="Memory"
          icon={MemoryStick}
          accent={C.diamond}
          danger={memPct != null && memPct > 0.9}
          value={current.memUsedBytes != null ? fmt.bytes(current.memUsedBytes) : "—"}
          unit={memPct != null ? `${Math.round(memPct * 100)}%` : undefined}
          sub={current.memLimitBytes ? `of ${fmt.bytes(current.memLimitBytes)}` : "container"}
          meter={
            current.memUsedBytes != null && current.memLimitBytes ? (
              <SegMeter
                value={current.memUsedBytes}
                max={current.memLimitBytes}
                accent={C.diamond}
                warnAt={0.8}
                dangerAt={0.9}
              />
            ) : undefined
          }
          spark={
            <MiniSpark data={col(recent, "memUsedBytes")} accent={C.diamond} danger={memPct != null && memPct > 0.9} />
          }
        />
        <VitalTile
          label="Disk"
          icon={HardDrive}
          accent={diskTone}
          danger={diskFrac != null && diskFrac >= 0.9}
          value={diskFrac != null ? Math.round(diskFrac * 100) : "—"}
          unit={diskFrac != null ? "%" : undefined}
          sub={
            diskHost?.availableBytes != null
              ? `${fmt.bytes(diskHost.availableBytes)} free`
              : "host volume"
          }
          meter={
            diskHost ? (
              <SegMeter
                value={diskHost.usedBytes}
                max={diskHost.totalBytes}
                accent={C.accent}
                warnAt={0.75}
                dangerAt={0.9}
              />
            ) : undefined
          }
          spark={<CapacityTrace fraction={diskFrac} accent={diskTone} />}
        />
      </div>
    </div>
  );
}

/* ── TickStreamPanel — centerpiece MSPT / TPS time series ──────────────── */
export function TickStreamPanel({
  series,
  current,
  rangeLabel,
  axis,
  live,
  metric,
  onMetric,
  tpsSupported,
  loaderLabel,
}: {
  series: Sample[];
  current: Sample;
  rangeLabel: string;
  axis: string[];
  live: boolean;
  metric: "mspt" | "tps";
  onMetric: (m: "mspt" | "tps") => void;
  tpsSupported: boolean;
  loaderLabel: string;
}) {
  const isMspt = metric === "mspt";
  const valsMspt = col(series, "msptAvg").filter((v): v is number => v != null);
  const valsMax = col(series, "msptMax").filter((v): v is number => v != null);
  const valsTps = col(series, "tps1").filter((v): v is number => v != null);
  // The worst single tick across the window — the stall that players feel as
  // input lag, which the smoothed average and TPS number both hide.
  const worstTick = valsMax.length ? Math.max(...valsMax) : current.msptMax ?? 0;
  const peak = isMspt
    ? worstTick
    : valsTps.length
      ? Math.min(...valsTps)
      : 0;
  const avg = isMspt
    ? valsMspt.length
      ? valsMspt.reduce((a, b) => a + b, 0) / valsMspt.length
      : 0
    : valsTps.length
      ? valsTps.reduce((a, b) => a + b, 0) / valsTps.length
      : 0;

  const cfg = isMspt
    ? {
        data: points(series, "msptAvg"),
        // Top the domain at the worst tick (capped) so spikes show without a
        // single huge GC pause flattening the rest of the trace.
        domain: [0, Math.max(120, Math.min(1100, worstTick * 1.1))] as [number, number],
        threshold: { value: 50, label: "50 ms budget" },
        invert: false,
        format: fmt.ms,
        overlay: points(series, "msptMax"),
      }
    : {
        data: points(series, "tps1"),
        domain: [0, 20] as [number, number],
        threshold: { value: 18, label: "18 TPS floor" },
        invert: true,
        format: fmt.tps,
        overlay: undefined,
      };

  return (
    <MetricPanel
      index="01"
      title="Tick performance"
      sub={`${rangeLabel}${live ? " · live" : ""}`}
      right={
        <div className="flex gap-1">
          {(["mspt", "tps"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => onMetric(m)}
              className={cn(
                "h-6 rounded-block border px-2.5 font-pixel text-2xs tracking-[0.06em] uppercase transition-colors",
                metric === m
                  ? "border-(--accent)/55 bg-(--accent)/14 text-(--accent)"
                  : "border-border-strong bg-secondary/40 text-text-muted hover:text-foreground",
              )}
            >
              {m.toUpperCase()}
            </button>
          ))}
        </div>
      }
    >
      {!tpsSupported ? (
        <GateNote icon={Gauge} title="Tick telemetry needs a Paper/Bukkit loader">
          {loaderLabel ? `${loaderLabel} doesn't` : "This loader doesn't"} expose the{" "}
          <code className="font-mono">/tps</code> and <code className="font-mono">/mspt</code>{" "}
          commands. Switch to Paper (or a Paper fork) to chart tick health here.
        </GateNote>
      ) : (
        <>
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <div className="flex items-baseline gap-2">
              <span className="font-display text-3xl tabular-nums" style={{ color: C.accent }}>
                {isMspt
                  ? current.msptAvg?.toFixed(1) ?? "—"
                  : current.tps1?.toFixed(1) ?? "—"}
              </span>
              <span className="font-mono text-2xs text-text-muted">
                {isMspt ? "ms now" : "tps now"}
              </span>
            </div>
            <span className="font-mono text-2xs text-text-faint">
              avg {isMspt ? `${avg.toFixed(1)} ms` : `${avg.toFixed(1)} tps`} ·{" "}
              {isMspt ? "worst tick " : "low "}
              <span style={{ color: isMspt && worstTick >= 100 ? C.danger : undefined }}>
                {isMspt ? `${peak.toFixed(0)} ms` : `${peak.toFixed(1)} tps`}
              </span>
            </span>
            <span className="flex-1" />
            {isMspt && (
              <span className="inline-flex items-center gap-1.5 font-mono text-2xs text-text-faint">
                <span className="h-0 w-3.5 border-t border-warning" /> worst tick
              </span>
            )}
            <span className="inline-flex items-center gap-1.5 font-mono text-2xs text-text-faint">
              <span className="h-0 w-3.5 border-t border-dashed border-destructive" /> {cfg.threshold.label}
            </span>
          </div>
          <StreamChart
            data={cfg.data}
            domain={cfg.domain}
            threshold={cfg.threshold}
            invert={cfg.invert}
            format={cfg.format}
            overlay={cfg.overlay}
            accent={C.accent}
            height={200}
            axis={axis}
            live={live}
            gridLines={4}
          />
        </>
      )}
    </MetricPanel>
  );
}

/* ── CPU ───────────────────────────────────────────────────────────────────
 * cpuPercent is an *all-cores* figure (cores × per-core %), so 100% is one
 * core, not the whole box. The chart scales to the host's core count
 * (`cores × 100`) so a healthy multi-core load isn't clipped at the top and
 * mis-read as "pinned", and "danger" means near total host capacity — not
 * just busier than a single core. */
export function CpuPanel({
  series,
  current,
  axis,
  cores,
}: {
  series: Sample[];
  current: Sample;
  axis: string[];
  cores: number | null;
}) {
  const vals = col(series, "cpuPercent").filter((v): v is number => v != null);
  const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  const observedMax = vals.length ? Math.max(...vals) : 0;
  const hasCores = cores != null && cores > 0;
  // Chart ceiling: the host's full CPU when known, else round the observed
  // peak up to the next whole core so the line never clips off the top.
  const ceilingPct = hasCores
    ? cores! * 100
    : Math.max(100, Math.ceil((observedMax || 100) / 100) * 100);
  const now = current.cpuPercent;
  const hostFrac = now != null && hasCores ? now / ceilingPct : null;
  const saturated = hostFrac != null ? hostFrac > 0.85 : now != null && now > 90;
  return (
    <MetricPanel
      index="02"
      title="CPU"
      accent={C.gold}
      tone={C.gold}
      sub={
        hostFrac != null
          ? `${Math.round(hostFrac * 100)}% of ${cores} cores`
          : now != null
            ? `${now.toFixed(0)}%`
            : "—"
      }
    >
      <div className="flex items-baseline gap-3">
        <span
          className="font-display text-2xl tabular-nums"
          style={{ color: saturated ? C.danger : C.gold }}
        >
          {now != null ? now.toFixed(0) : "—"}
          <span className="text-base">%</span>
        </span>
        <span className="font-mono text-2xs text-text-faint">
          {hasCores
            ? `${(avg / 100).toFixed(1)} of ${cores} cores avg${
                now != null ? ` · ${(now / 100).toFixed(1)} now` : ""
              }`
            : `avg ${avg.toFixed(0)}% · container, all cores`}
        </span>
      </div>
      <StreamChart
        data={points(series, "cpuPercent")}
        domain={[0, ceilingPct]}
        threshold={
          hasCores
            ? { value: Math.round(ceilingPct * 0.85), label: "saturation" }
            : { value: 85, label: "85%" }
        }
        format={fmt.pct}
        accent={C.gold}
        height={104}
        axis={axis}
        gridLines={3}
      />
      {hasCores && (
        <p className="font-mono text-2xs text-text-faint">
          All-cores container CPU on a {cores}-core host — 100% = one core busy.
        </p>
      )}
    </MetricPanel>
  );
}

/* ── Spark CPU profiler (optional, loader-aware) ────────────────────────────
 * The "what's eating CPU" answer: run a short profile on the server and link the
 * flame-graph report. How spark is sourced depends on the loader (see
 * `spark.get`): on a MOD loader it's a pinned Modrinth mod Beacon adds/removes
 * through the loadout; on the PLUGIN family (Paper/Purpur/Folia) it's bundled
 * (1.21+) or a manual plugin, detected live — not Beacon-managed. This card
 * branches on that so it never offers a broken "install" where spark isn't on
 * Modrinth. */
const SPARK_DURATIONS = [10, 15, 30] as const;

export function SparkProfilerPanel({
  spark,
  readOnly,
}: {
  spark: SparkStatus | null;
  readOnly: boolean;
}) {
  const [seconds, setSeconds] = React.useState<number>(15);
  const [running, setRunning] = React.useState(false);
  const [result, setResult] = React.useState<SparkProfileResult | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [toggling, setToggling] = React.useState(false);
  // Which way the queued recreate is heading, so the card can show the right
  // "restarting…" copy after add vs. remove.
  const [toggleQueued, setToggleQueued] = React.useState<null | "added" | "removed">(
    null,
  );
  const [toggleError, setToggleError] = React.useState<string | null>(null);

  // On a mod loader spark is a loadout mod, so add/remove flows through the same
  // audited recreate as the mod picker — this card is the feature-owned entry
  // point (the picker links here instead of letting you remove spark there).
  // Only called when `spark.manageable` (the plugin family has no toggle).
  async function setSparkEnabled(enabled: boolean) {
    setToggling(true);
    setToggleError(null);
    try {
      const res = await fetch("/api/admin/performance/spark", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setToggleError(
          body?.error ?? `Couldn't ${enabled ? "add" : "remove"} spark (${res.status}).`,
        );
        return;
      }
      setToggleQueued(enabled ? "added" : "removed");
    } catch (e) {
      setToggleError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setToggling(false);
    }
  }

  async function run() {
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch("/api/admin/performance/profile", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ durationSeconds: seconds }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? `Profiler failed (${res.status}).`);
        return;
      }
      setResult((await res.json()) as SparkProfileResult);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Profiler request failed.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <MetricPanel index="10" title="CPU profiler" accent={C.gold} tone={C.gold} sub="spark">
      {!spark ? (
        <GateNote icon={Flame} title="Profiler unavailable">
          admin-rpc didn&apos;t answer, so spark readiness is unknown. It returns once the privileged
          service is reachable.
        </GateNote>
      ) : !spark.compatible ? (
        <GateNote icon={Flame} title="Profiling needs Paper or a mod loader">
          {spark.reason ??
            `This server runs ${spark.loaderLabel}, which has no plugin or mod surface.`}
        </GateNote>
      ) : spark.manageable && readOnly && !spark.ready ? (
        <div className={cn("space-y-2 rounded-block border p-3", managedPanelStyle)}>
          <p className="text-sm text-text-secondary">
            To run a CPU profile, add spark to the active loadout in beacon.yaml and apply it.
          </p>
          <ManagedSettingLink />
        </div>
      ) : spark.manageable && !spark.ready ? (
        // Mod loader, spark not in the loadout yet → add it (pinned) + apply.
        <div className="flex flex-col gap-3">
          <p className="text-xs leading-relaxed text-text-muted">
            spark profiles the server and attributes CPU to the exact mod, GC, or worldgen path —
            the precise &quot;what&apos;s eating CPU&quot; answer. On {spark.loaderLabel}{" "}
            it&apos;s a
            mod in your loadout; add it to profile here.
          </p>
          {toggleQueued === "added" ? (
            <p className="rounded-block border border-(--accent)/40 bg-(--accent)/10 px-3 py-2 text-2xs text-(--accent)">
              Installing spark — the server is restarting. Refresh this page in a minute, then run a
              profile.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setSparkEnabled(true)}
                disabled={toggling || spark.operationInFlight}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-block border border-(--accent)/55 bg-(--accent)/14 px-3 font-pixel text-2xs tracking-[0.06em] text-(--accent) uppercase transition-colors hover:bg-(--accent)/20 disabled:opacity-60",
                )}
              >
                <Flame className="size-3" aria-hidden />
                {toggling ? "Adding…" : "Add spark & apply"}
              </button>
              <Link
                className="font-mono text-2xs text-text-muted underline-offset-2 hover:text-foreground hover:underline"
                href="/admin/server/mods"
              >
                or manage on Server → Mods
              </Link>
            </div>
          )}
          {spark.operationInFlight && toggleQueued !== "added" && (
            <p className="text-2xs text-text-faint">
              A server operation is already running — try again once it finishes.
            </p>
          )}
          {toggleError && <p className="text-2xs text-danger">{toggleError}</p>}
        </div>
      ) : !spark.ready ? (
        // Plugin family (Paper/Purpur/Folia) without spark present, or the
        // server is unreachable. spark isn't on Modrinth here, so there's no
        // one-click add — guide to the bundle / plugin instead of a broken flow.
        <GateNote
          icon={Flame}
          title={spark.serverReachable ? "spark isn't installed" : "Server unreachable"}
        >
          {spark.reason ?? `spark isn't available on this ${spark.loaderLabel} server.`}
          {spark.serverReachable && spark.delivery === "plugin" && (
            <>
              {" "}
              <a
                className="underline underline-offset-2 hover:text-foreground"
                href="https://spark.lucko.me/download"
                target="_blank"
                rel="noreferrer"
              >
                Get spark ↗
              </a>
            </>
          )}
        </GateNote>
      ) : (
        // Ready: spark is on the running server — a pinned mod (mod loader) or
        // bundled/installed plugin (plugin family).
        <div className="flex flex-col gap-3">
          <p className="text-xs leading-relaxed text-text-muted">
            Samples the server for a few seconds and uploads a flame-graph report to{" "}
            <span className="text-text-secondary">spark.lucko.me</span> — it attributes CPU to the exact
            mod, GC, or worldgen path.
          </p>
          {spark.manageable && !spark.applied && (
            <p className="rounded-block border border-warning/40 bg-warning/5 px-3 py-2 text-2xs text-warning">
              {readOnly
                ? "Apply beacon.yaml to load spark on the server before profiling."
                : "spark is in your loadout but not on the running server yet — apply it on Server → Mods before profiling."}
            </p>
          )}
          {!spark.manageable && (
            <p className="text-2xs text-text-faint">
              {spark.bundled
                ? `spark ships with ${spark.loaderLabel} — no install needed.`
                : "spark plugin detected on the server."}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex gap-1">
              {SPARK_DURATIONS.map((d) => (
                <button
                  key={d}
                  type="button"
                  disabled={running}
                  onClick={() => setSeconds(d)}
                  className={cn(
                    "h-7 rounded-block border px-2.5 font-pixel text-2xs tracking-[0.06em] uppercase transition-colors disabled:opacity-50",
                    seconds === d
                      ? "border-(--accent)/55 bg-(--accent)/14 text-(--accent)"
                      : "border-border-strong bg-secondary/40 text-text-muted hover:text-foreground",
                  )}
                >
                  {d}s
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={run}
              disabled={running}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-block border border-(--accent)/55 bg-(--accent)/14 px-3 font-pixel text-2xs tracking-[0.06em] text-(--accent) uppercase transition-colors hover:bg-(--accent)/20 disabled:opacity-60",
              )}
            >
              <Flame className="size-3" aria-hidden />
              {running ? `Profiling… ${seconds}s` : "Run profile"}
            </button>
          </div>

          {result && <SparkResult result={result} />}
          {error && <p className="text-2xs text-danger">{error}</p>}

          <p className="font-mono text-2xs text-text-faint">
            Deeper profiling: run <code className="text-text-muted">/spark profiler --timeout 120</code>{" "}
            in-game.
          </p>

          {/* Removal lives here only when Beacon owns spark (a mod loader's
              loadout mod). On the plugin family spark is bundled/manual, so
              there's nothing for Beacon to remove. */}
          {spark.manageable && readOnly && (
            <div className={cn("flex flex-wrap items-center justify-between gap-2 rounded-block border p-3", managedPanelStyle)}>
              <span className="text-sm text-text-secondary">spark installation</span>
              <ManagedSettingLink />
            </div>
          )}
          {spark.manageable && !readOnly && (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border/50 pt-2.5">
              {toggleQueued === "removed" ? (
                <p className="text-2xs text-warning">
                  Removing spark — the server is restarting. Refresh this page in a minute.
                </p>
              ) : (
                <>
                  <span className="text-2xs text-text-faint">spark is a mod in your loadout.</span>
                  <button
                    type="button"
                    onClick={() => setSparkEnabled(false)}
                    disabled={toggling || spark.operationInFlight}
                    className="text-2xs text-text-muted underline-offset-2 hover:text-danger hover:underline disabled:opacity-50"
                  >
                    {toggling ? "Removing…" : "Remove spark & apply"}
                  </button>
                </>
              )}
            </div>
          )}
          {toggleError && <p className="text-2xs text-danger">{toggleError}</p>}
        </div>
      )}
    </MetricPanel>
  );
}

function SparkResult({ result }: { result: SparkProfileResult }) {
  if (result.status === "ok" && result.reportUrl) {
    return (
      <a
        href={result.reportUrl}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1.5 rounded-block border border-(--accent)/40 bg-(--accent)/10 px-3 py-2 font-display text-xs text-(--accent) shadow-(--shadow-block-sm) hover:bg-(--accent)/16"
      >
        Open spark report ↗
      </a>
    );
  }
  const message =
    result.status === "not-installed"
      ? result.detail ||
        "spark isn't responding on the running server. Add it (mod loader) or install/enable the plugin (Paper/Purpur)."
      : result.status === "unavailable"
        ? "The Minecraft server was unreachable."
        : result.detail || "The profile didn't produce a report. Try the in-game command.";
  return (
    <p className="rounded-block border border-border-strong bg-muted/20 px-3 py-2 text-2xs text-text-muted">
      {message}
    </p>
  );
}

export function MemoryBudgetPanel({
  budget,
}: {
  budget: MemoryBudget | null | undefined;
}) {
  if (!budget) {
    return (
      <MetricPanel index="03" title="Memory budget" accent={C.diamond} tone={C.diamond}>
        <GateNote icon={MemoryStick} title="Memory budget unavailable">
          Docker did not return the live Minecraft container env, so Beacon cannot split JVM heap from
          the container cap yet.
        </GateNote>
      </MetricPanel>
    );
  }

  const heap = budget.minecraftHeapBytes;
  const limit = budget.containerLimitBytes;
  const expected = budget.expectedContainerLimitBytes;
  const used = budget.containerUsageBytes;
  const headroom = budget.headroomBytes;
  const usagePct = used != null && limit ? used / limit : null;
  const heapPct = heap != null && limit ? heap / limit : null;
  const headroomPct = headroom != null && limit ? headroom / limit : null;
  const source =
    budget.minecraftHeapSource && budget.minecraftHeapValue
      ? `${budget.minecraftHeapSource}=${budget.minecraftHeapValue}`
      : "heap env unknown";
  const diffTone = budgetDiffTone(limit, expected);

  return (
    <MetricPanel
      index="03"
      title="Memory budget"
      accent={C.diamond}
      tone={C.diamond}
      sub={source}
      right={
        <Badge tone={diffTone === "warning" ? "warning" : "success"}>
          {diffTone === "warning" ? "custom cap" : "in sync"}
        </Badge>
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <BudgetStat
          label="Minecraft heap"
          value={heap != null ? fmt.bytes(heap) : "—"}
          detail="JVM Xmx budget"
        />
        <BudgetStat
          label="Docker cap"
          value={limit != null ? fmt.bytes(limit) : "—"}
          detail={expected != null ? `Beacon expects ${fmt.bytes(expected)}` : "container limit"}
        />
        <BudgetStat
          label="Reserved headroom"
          value={headroom != null ? fmt.bytes(headroom) : "—"}
          detail="off-heap + process margin"
        />
      </div>

      <div className="rounded-block border border-border-strong bg-muted/20 p-3">
        <div className="mb-2 flex items-center justify-between gap-3">
          <span className="font-display text-xs text-foreground">
            Live container usage
          </span>
          <span className="font-mono text-2xs text-text-faint">
            {used != null ? fmt.bytes(used) : "—"}
            {usagePct != null ? ` · ${Math.round(usagePct * 100)}%` : ""}
          </span>
        </div>
        <div className="h-5 overflow-hidden rounded-block border border-border-strong bg-background shadow-(--shadow-bevel)">
          {limit != null && (
            <div className="flex h-full">
              <div
                className="bg-primary/45"
                style={{ width: `${Math.max(0, Math.min(1, heapPct ?? 0)) * 100}%` }}
              />
              <div
                className="bg-mc-diamond/25"
                style={{ width: `${Math.max(0, Math.min(1, headroomPct ?? 0)) * 100}%` }}
              />
            </div>
          )}
          {usagePct != null && (
            <div
              className="relative -mt-5 h-full border-r-2 border-warning bg-warning/20"
              style={{ width: `${Math.max(0, Math.min(1, usagePct)) * 100}%` }}
            />
          )}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-2xs text-text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-[1px] bg-primary/45" />
            JVM heap budget
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-[1px] bg-mc-diamond/25" />
            Docker headroom
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-[1px] bg-warning/40" />
            Current working set
          </span>
        </div>
      </div>
    </MetricPanel>
  );
}

function BudgetStat({
  label,
  value,
  detail,
}: {
  label: string;
  value: React.ReactNode;
  detail: string;
}) {
  return (
    <div className="rounded-block border border-border-strong bg-muted/20 p-3">
      <div className="font-mono text-2xs text-text-muted">{label}</div>
      <div className="mt-1 font-display text-xl tabular-nums text-foreground">{value}</div>
      <div className="mt-1 text-xs text-text-faint">{detail}</div>
    </div>
  );
}

/* ── Memory (container working set) ────────────────────────────────────── */
export function MemoryPanel({
  series,
  current,
  axis,
}: {
  series: Sample[];
  current: Sample;
  axis: string[];
}) {
  const pct =
    current.memUsedBytes != null && current.memLimitBytes
      ? current.memUsedBytes / current.memLimitBytes
      : null;
  const limit = current.memLimitBytes ?? Math.max(...col(series, "memUsedBytes").map((v) => v ?? 0), 1);
  return (
    <MetricPanel
      index="04"
      title="Memory history"
      accent={C.diamond}
      tone={C.diamond}
      sub={current.memLimitBytes ? `limit ${fmt.bytes(current.memLimitBytes)}` : "RSS"}
    >
      <div className="flex flex-wrap items-baseline gap-3">
        <span
          className="font-display text-2xl tabular-nums"
          style={{ color: pct != null && pct > 0.9 ? C.danger : C.diamond }}
        >
          {current.memUsedBytes != null ? fmt.bytes(current.memUsedBytes) : "—"}
        </span>
        <span className="font-mono text-2xs text-text-faint">
          {pct != null ? `${Math.round(pct * 100)}% of limit` : "working set (RSS)"}
        </span>
      </div>
      <StreamChart
        data={points(series, "memUsedBytes")}
        domain={[0, limit]}
        threshold={current.memLimitBytes ? { value: limit * 0.9, label: "90%" } : undefined}
        format={fmt.bytes}
        accent={C.diamond}
        height={104}
        axis={axis}
        gridLines={3}
      />
      <p className="font-mono text-2xs text-text-faint">
        Container working set (RSS) — the OS view of the process, not the JVM heap.
      </p>
    </MetricPanel>
  );
}

/* ── World load (players + entities read from the server; chunks need spark) ──── */
const DIM_META: Record<string, { label: string; color: string }> = {
  "minecraft:overworld": { label: "Overworld", color: C.accent },
  "minecraft:the_nether": { label: "Nether", color: C.nether },
  "minecraft:the_end": { label: "The End", color: C.end },
};
const dimMeta = (d: string) => DIM_META[d] ?? { label: d, color: C.faint };

function LoadStat({
  label,
  value,
  color,
  hint,
}: {
  label: string;
  value: string;
  color: string;
  hint?: string;
}) {
  return (
    <div className="rounded-block border border-border-strong bg-muted/20 p-3">
      <span className="font-mono text-2xs tracking-[0.07em] text-text-muted">{label}</span>
      <div
        className="mt-1 font-display text-2xl leading-none tabular-nums"
        style={{ color }}
      >
        {value}
      </div>
      {hint && <div className="mt-1 font-mono text-2xs text-text-faint">{hint}</div>}
    </div>
  );
}

export function LoadPanel({
  current,
  worldLoad,
}: {
  current: Sample;
  worldLoad: WorldLoadSnapshot | null;
}) {
  // `worldLoad` is freshness-gated upstream (queryMetrics), so a stale count is
  // already null here — show "—" rather than the last healthy numbers as if live.
  const entitiesNow = worldLoad?.entitiesTotal ?? null;
  const players = current.playersOnline;
  const perPlayer =
    entitiesNow != null && players != null && players > 0
      ? Math.round(entitiesNow / players)
      : null;
  const dims = worldLoad?.byDimension ?? [];
  const dimTotal = Math.max(1, worldLoad?.entitiesTotal ?? 0);

  return (
    <MetricPanel index="05" title="World load" sub="players + entities">
      <div className="grid grid-cols-2 gap-3">
        <LoadStat
          label="Players"
          value={players != null ? fmt.int(players) : "—"}
          color={C.accent}
        />
        <LoadStat
          label="Entities"
          value={entitiesNow != null ? fmt.int(entitiesNow) : "—"}
          color={C.gold}
          hint={entitiesNow == null ? "counting…" : "ticking, all dims"}
        />
      </div>

      {dims.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {dims.map((d) => {
            const m = dimMeta(d.dimension);
            return (
              <div
                key={d.dimension}
                className="grid grid-cols-[100px_1fr_56px] items-center gap-2.5"
              >
                <span className="inline-flex items-center gap-1.5 font-mono text-2xs text-text-muted">
                  <span
                    className="size-2 rounded-[1px]"
                    style={{ background: m.color, boxShadow: `0 0 6px ${m.color}66` }}
                  />
                  {m.label}
                </span>
                <div className="h-1.5 overflow-hidden rounded-[1px] bg-secondary/40">
                  <span
                    className="block h-full"
                    style={{ width: `${(d.entities / dimTotal) * 100}%`, background: m.color }}
                  />
                </div>
                <span className="text-right font-mono text-2xs text-text-secondary">
                  {fmt.int(d.entities)}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex items-center justify-between border-t border-border-strong/50 pt-2.5">
        <span className="font-mono text-2xs text-text-faint">entities / player</span>
        <span className="font-mono text-2xs text-text-secondary">
          {perPlayer != null ? perPlayer : "—"}
        </span>
      </div>
      {worldLoad && (
        <div className="flex items-center justify-between">
          <span className="font-mono text-2xs text-text-faint">dropped items</span>
          <span className="font-mono text-2xs text-text-secondary">
            {fmt.int(worldLoad.itemsTotal)}
          </span>
        </div>
      )}
    </MetricPanel>
  );
}

/* ── Network ───────────────────────────────────────────────────────────── */
export function NetworkPanel({
  series,
  current,
}: {
  series: Sample[];
  current: Sample;
}) {
  const ping = current.pingMs;
  const pingTone = ping == null ? C.faint : ping < 60 ? C.accent : ping < 140 ? C.warn : C.danger;
  return (
    <MetricPanel index="06" title="Network" accent={C.lapis} tone={C.lapis} sub="container I/O">
      <div className="grid grid-cols-2 gap-4">
        <NetPair label="↓ inbound" value={current.netRxBytesPerSec} data={col(series, "netRxBytesPerSec")} color={C.accent} />
        <NetPair label="↑ outbound" value={current.netTxBytesPerSec} data={col(series, "netTxBytesPerSec")} color={C.lapis} />
      </div>
      <div className="flex items-center gap-3 border-t border-border-strong/50 pt-2.5">
        <span className="font-mono text-2xs text-text-muted">ping</span>
        <div className="flex-1">
          <SegMeter value={Math.min(ping ?? 0, 260)} max={260} segments={26} accent={C.lapis} warnAt={0.35} dangerAt={0.6} />
        </div>
        <span className="font-display text-base" style={{ color: pingTone }}>
          {ping != null ? `${ping} ms` : "—"}
        </span>
      </div>
    </MetricPanel>
  );
}

function NetPair({
  label,
  value,
  data,
  color,
}: {
  label: string;
  value: number | null;
  data: Array<number | null>;
  color: string;
}) {
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between">
        <span className="font-mono text-2xs text-text-muted">{label}</span>
        <span className="font-display text-base" style={{ color }}>
          {value != null ? fmt.rate(value) : "—"}
        </span>
      </div>
      <MiniSpark data={data} accent={color} height={30} />
    </div>
  );
}

/* ── Storage & world ───────────────────────────────────────────────────── */
type StoragePart = {
  key: string;
  label: string;
  bytes: number;
  color: string;
  hint: string;
};

export function StoragePanel({
  disk,
  snapshots,
}: {
  disk: DiskUsage;
  snapshots: SnapshotList;
}) {
  const host = hostDisk(disk);
  const world = disk?.data.available ? disk.data.sizeBytes ?? 0 : null;
  const localBackups = disk?.backups.available ? disk.backups.sizeBytes ?? 0 : null;
  const snap = summarizeSnapshots(snapshots);
  const hasAnyReading = host || world != null || localBackups != null;

  if (!hasAnyReading) {
    return (
      <MetricPanel index="07" title="Storage & world" accent={C.xp} tone={C.xp}>
        <GateNote icon={HardDrive} title="Disk usage unavailable">
          The world and backup directories sit behind admin-rpc and weren&apos;t reachable for this
          read. They return once the privileged service answers.
        </GateNote>
      </MetricPanel>
    );
  }

  const worldInBar =
    world != null &&
    (!host || host.scope === "data" || host.scope === "shared" || host.scope === "local");
  const backupsInBar =
    localBackups != null &&
    (!host || host.scope === "backups" || host.scope === "shared" || host.scope === "local");
  const hostUsed = host?.usedBytes ?? ((world ?? 0) + (localBackups ?? 0));
  const accounted = (worldInBar ? world : 0) + (backupsInBar ? localBackups : 0);
  const otherUsed = host ? Math.max(0, hostUsed - accounted) : 0;
  const barTotal = Math.max(
    host?.totalBytes ?? 0,
    accounted + (host?.availableBytes ?? 0),
    accounted,
    1,
  );
  const candidateParts: Array<StoragePart | null> = [
    worldInBar
      ? {
          key: "world",
          label: "World & data",
          bytes: world ?? 0,
          color: C.xp,
          hint: "Live Minecraft data and server files.",
        }
      : null,
    backupsInBar
      ? {
          key: "backups",
          label: "Local backup store",
          bytes: localBackups ?? 0,
          color: C.gold,
          hint: "Physical bytes currently used by local snapshot storage.",
        }
      : null,
    host && otherUsed > 0
      ? {
          key: "other",
          label: "Other host usage",
          bytes: otherUsed,
          color: C.lapis,
          hint: "Everything else on the same filesystem, including images, logs, and OS files.",
        }
      : null,
    host
      ? {
          key: "available",
          label: "Available",
          bytes: host.availableBytes,
          color: C.accent,
          hint: "Space still available on the selected filesystem.",
        }
      : null,
  ];
  const parts = candidateParts.filter(
    (part): part is StoragePart => part != null && part.bytes > 0,
  );

  const hostPct = host ? Math.round(host.usedFraction * 100) : null;
  const storageTone = pressureColor(host?.usedFraction ?? null);
  const backupHint =
    disk?.backups.fileCount != null && disk.backups.fileCount > 0
      ? `${disk.backups.fileCount} local entr${disk.backups.fileCount === 1 ? "y" : "ies"}${
          disk.backups.latestAt ? ` · latest ${relTime(disk.backups.latestAt)}` : ""
        }`
      : localBackups != null
        ? "No local snapshots yet"
        : "Backup path unavailable";

  return (
    <MetricPanel
      index="07"
      title="Storage pressure"
      accent={storageTone}
      tone={storageTone}
      sub={host ? `${hostPct}% ${host.label.toLowerCase()} used` : "local paths only"}
    >
      <div className="flex items-end justify-between gap-3">
        <div>
          <span className="font-mono text-2xs text-text-muted">
            {host ? host.label : "Measured local storage"}
          </span>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="font-display text-3xl leading-none tabular-nums">
              {host ? `${hostPct}%` : fmt.bytes(accounted)}
            </span>
            <span className="font-mono text-2xs text-text-faint">
              {host ? "used" : "known"}
            </span>
          </div>
        </div>
        <div className="text-right font-mono text-2xs text-text-faint">
          {host ? (
            <>
              <div>{fmt.bytes(host.availableBytes)} available</div>
              <div>of {fmt.bytes(host.totalBytes)}</div>
            </>
          ) : (
            <div>capacity unavailable</div>
          )}
        </div>
      </div>

      <StorageCompositionBar parts={parts} totalBytes={barTotal} />

      {host && host.scope !== "shared" && host.scope !== "local" && (
        <p className="text-xs leading-relaxed text-text-muted">
          Capacity bar follows the {host.label.toLowerCase()} because it is currently the
          tighter mount. Other local paths remain listed below.
        </p>
      )}

      <div className="grid overflow-hidden rounded-block border border-border-strong bg-border-strong sm:grid-cols-2">
        <StorageFact
          label="World & data"
          value={world != null ? fmt.bytes(world) : "Unknown"}
          hint={world != null ? "Live server files" : "Data path unavailable"}
        />
        <StorageFact
          label="Local backup store"
          value={localBackups != null ? fmt.bytes(localBackups) : "Unknown"}
          hint={backupHint}
        />
        <StorageFact
          label="Snapshot coverage"
          value={snap.logicalBytes > 0 ? fmt.bytes(snap.logicalBytes) : "None"}
          hint={
            snap.fullCount > 0
              ? `${snap.fullCount} full snapshot${snap.fullCount === 1 ? "" : "s"} protected`
              : "No world snapshots yet"
          }
        />
        <StorageFact
          label="Dedup delta"
          value={snap.deltaBytes != null ? fmt.bytes(snap.deltaBytes) : "—"}
          hint={
            snap.resticCount > 0
              ? "New bytes added across restic snapshots"
              : "Shown once restic snapshots exist"
          }
        />
      </div>
    </MetricPanel>
  );
}

function StorageCompositionBar({
  parts,
  totalBytes,
}: {
  parts: StoragePart[];
  totalBytes: number;
}) {
  const firstKey = parts[0]?.key ?? null;
  const [activeKey, setActiveKey] = React.useState<string | null>(firstKey);
  const active = parts.find((part) => part.key === activeKey) ?? parts[0] ?? null;

  if (parts.length === 0) {
    return (
      <div className="grid h-12 place-items-center rounded-block border border-dashed border-border-strong bg-muted/20 font-mono text-2xs text-text-faint">
        waiting for disk sample
      </div>
    );
  }

  return (
    <div>
      <div className="flex h-12 w-full overflow-hidden rounded-block border border-black/35 bg-secondary/35 shadow-(--shadow-bevel)">
        {parts.map((part) => {
          const pct = Math.max(0, Math.min(1, part.bytes / totalBytes));
          const isActive = active?.key === part.key;
          return (
            <button
              key={part.key}
              type="button"
              aria-label={`${part.label}: ${fmt.bytes(part.bytes)}`}
              aria-pressed={isActive}
              title={`${part.label} · ${fmt.bytes(part.bytes)}`}
              className={cn(
                "relative h-full min-w-2 outline-none transition-[flex-basis,filter,opacity] duration-(--duration-slow) ease-(--ease-emphasized)",
                "hover:brightness-125 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring",
                isActive ? "opacity-100" : "opacity-70",
              )}
              style={{
                flexBasis: `${pct * 100}%`,
                background: part.color,
                boxShadow:
                  "inset 0 1px 0 rgba(255,255,255,.20), inset -1px 0 0 rgba(0,0,0,.32)",
              }}
              onMouseEnter={() => setActiveKey(part.key)}
              onFocus={() => setActiveKey(part.key)}
              onClick={() => setActiveKey(part.key)}
            >
              {isActive && (
                <span className="absolute inset-y-0 left-0 w-1/2 animate-(--animate-pixel-shimmer) bg-white/20" />
              )}
            </button>
          );
        })}
      </div>
      {active && (
        <div
          key={active.key}
          className="mt-2 flex animate-fade-in items-start justify-between gap-3 rounded-block border border-border-strong bg-muted/25 px-3 py-2"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                aria-hidden
                className="size-2.5 rounded-[1px]"
                style={{ background: active.color, boxShadow: `0 0 8px ${active.color}` }}
              />
              <span className="font-display text-xs text-foreground">
                {active.label}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-text-muted">{active.hint}</p>
          </div>
          <span className="shrink-0 font-mono text-xs text-text-secondary">
            {fmt.bytes(active.bytes)}
          </span>
        </div>
      )}
    </div>
  );
}

function StorageFact({
  label,
  value,
  hint,
}: {
  label: string;
  value: React.ReactNode;
  hint: string;
}) {
  return (
    <div className="min-w-0 bg-card px-3 py-2.5">
      <div className="truncate font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
        {label}
      </div>
      <div className="mt-1 font-display text-lg leading-none text-foreground">
        {value}
      </div>
      <p
        className="mt-1 line-clamp-2 font-mono text-2xs text-text-muted"
        title={hint}
      >
        {hint}
      </p>
    </div>
  );
}

/* ── Incidents & events (real, from operations) ────────────────────────── */
export function IncidentsPanel({ items }: { items: IncidentItem[] }) {
  const active = items.filter((i) => i.active).length;
  return (
    <MetricPanel
      index="09"
      title="Incidents & events"
      sub={active ? `${active} in progress` : "all resolved"}
      right={
        <span className="inline-flex items-center gap-1.5 font-mono text-2xs" style={{ color: active ? C.danger : C.accent }}>
          {active ? <Flame className="size-3" /> : <Activity className="size-3" />}
          {active ? `${active} ongoing` : "healthy"}
        </span>
      }
    >
      {items.length === 0 ? (
        <GateNote icon={Activity} title="No recent events">
          Restarts, backups, mod applies, and world/loader switches show up here as they run. The
          server&apos;s been quiet.
        </GateNote>
      ) : (
        <div className="flex flex-col">
          {items.map((it, i) => (
            <div key={it.id} className="flex gap-3.5 py-2.5">
              <div className="relative flex w-3 shrink-0 justify-center pt-1">
                <span
                  className={cn("z-10 size-2.5 rotate-45 rounded-[2px]", it.active && "animate-pixel-pulse")}
                  style={{ background: it.color, boxShadow: `0 0 8px ${it.color}` }}
                />
                {i < items.length - 1 && (
                  <span className="absolute top-3.5 -bottom-3 w-px bg-border-strong" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-2xs tracking-[0.08em]" style={{ color: it.color }}>
                    {it.sevLabel}
                  </span>
                  <span className="font-display text-sm text-foreground">{it.title}</span>
                  {it.durationLabel && (
                    <Badge tone={it.active ? "danger" : "muted"} size="sm">
                      {it.durationLabel}
                    </Badge>
                  )}
                  <span className="flex-1" />
                  <span className="font-mono text-2xs text-text-faint">{relTime(it.at)}</span>
                </div>
                {it.detail && <p className="mt-1 text-xs leading-relaxed text-text-muted">{it.detail}</p>}
              </div>
            </div>
          ))}
        </div>
      )}
    </MetricPanel>
  );
}

/* ── Backups (real, from snapshot.list) ────────────────────────────────── */
export function BackupsPanel({ snapshots }: { snapshots: SnapshotList }) {
  if (!snapshots) {
    return (
      <MetricPanel index="08" title="Backups">
        <GateNote icon={Archive} title="Backups unavailable">
          The snapshot directory sits behind admin-rpc and wasn&apos;t reachable for this read.
        </GateNote>
      </MetricPanel>
    );
  }
  const items = snapshots.snapshots;
  const summary = summarizeSnapshots(snapshots);
  return (
    <MetricPanel
      index="08"
      title="Backups"
      sub={
        summary.logicalBytes > 0
          ? `${items.length} retained · ${fmt.bytes(summary.logicalBytes)} protected`
          : `${items.length} retained`
      }
    >
      {items.length === 0 ? (
        <GateNote icon={Archive} title="No snapshots yet">
          Take a snapshot from the toolbar or schedule automatic backups on the{" "}
          <Link className="text-(--accent) underline-offset-2 hover:underline" href="/admin/snapshots">
            snapshots
          </Link>{" "}
          page.
        </GateNote>
      ) : (
        <div className="flex flex-col">
          {items.slice(0, 6).map((b) => {
            const m = b.manifest;
            const label = m.name || `${m.kind === "config" ? "Config" : "Full"} snapshot`;
            const logicalBytes = snapshotLogicalBytes(b);
            const deltaBytes =
              m.world?.engine === "restic" ? m.world.deltaBytes : null;
            return (
              <div
                key={m.id}
                className="flex items-center gap-3 border-b border-border-strong/40 py-2.5 last:border-b-0"
              >
                <span className="grid size-[22px] shrink-0 place-items-center rounded-block border border-(--accent)/40 bg-(--accent)/14 text-(--accent)">
                  <Archive className="size-3" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[13px] text-text-secondary">{label}</span>
                    {m.world?.engine === "restic" && (
                      <Badge tone="xp" size="sm">
                        RESTIC
                      </Badge>
                    )}
                    {m.trigger === "manual" && (
                      <Badge tone="gold" size="sm">
                        MANUAL
                      </Badge>
                    )}
                    {m.pinned && (
                      <Badge tone="diamond" size="sm">
                        PINNED
                      </Badge>
                    )}
                  </div>
                  <span className="font-mono text-2xs text-text-faint">
                    {m.server.loaderLabel}
                    {m.server.mcVersion ? ` ${m.server.mcVersion}` : ""}
                  </span>
                </div>
                <div className="text-right">
                  <div className="font-mono text-2xs text-text-secondary">
                    {logicalBytes > 0 ? fmt.bytes(logicalBytes) : "Config"}
                  </div>
                  <div className="font-mono text-2xs text-text-faint">
                    {m.world?.engine === "restic"
                      ? deltaBytes != null
                        ? `+${fmt.bytes(deltaBytes)} new · ${relTime(m.createdAt)}`
                        : `deduped · ${relTime(m.createdAt)}`
                      : m.world
                        ? `on disk · ${relTime(m.createdAt)}`
                        : relTime(m.createdAt)}
                  </div>
                </div>
              </div>
            );
          })}
          {summary.resticCount > 0 && (
            <p className="border-t border-border-strong/50 pt-2.5 text-xs leading-relaxed text-text-muted">
              Snapshot rows show logical protected world size. The Storage panel shows the
              deduplicated local repository bytes actually occupying disk.
            </p>
          )}
        </div>
      )}
    </MetricPanel>
  );
}
