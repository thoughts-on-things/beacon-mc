"use client";
import { C } from "./palette";

import * as React from "react";
import {
  METRIC_RANGE_PLANS,
  type MetricRange,
  type MetricSample,
  type ServerMetrics,
} from "@beacon/shared/server-metrics";
import { PerfToolbar, type HealthTone } from "./toolbar";
import {
  BackupsPanel,
  CpuPanel,
  HeroVitals,
  IncidentsPanel,
  LoadPanel,
  MemoryBudgetPanel,
  MemoryPanel,
  NetworkPanel,
  SparkProfilerPanel,
  StoragePanel,
  TickStreamPanel,
} from "./panels";
import { toIncidents } from "./incidents";
import { relTime } from "./charts";
import type { PerformanceConsoleData } from "../_data";

const BLANK: MetricSample = {
  t: 0,
  tps1: null,
  tps5: null,
  tps15: null,
  msptAvg: null,
  msptMin: null,
  msptMax: null,
  cpuPercent: null,
  memUsedBytes: null,
  memLimitBytes: null,
  netRxBytesPerSec: null,
  netTxBytesPerSec: null,
  playersOnline: null,
  playersMax: null,
  pingMs: null,
  entitiesTotal: null,
};

export function PerformanceConsole({
  data,
  loadoutsManaged,
}: {
  data: PerformanceConsoleData;
  loadoutsManaged: boolean;
}) {
  const [rangeKey, setRangeKey] = React.useState<MetricRange>(
    data.metrics?.range ?? "live",
  );
  const [metrics, setMetrics] = React.useState<ServerMetrics | null>(data.metrics);
  const [live, setLive] = React.useState(true);
  const [metric, setMetric] = React.useState<"mspt" | "tps">("mspt");
  const [stale, setStale] = React.useState(false);

  // Refresh on range change + mount, then poll while "streaming" (fast for
  // live, lazy for fixed windows). Single effect with an inline async loader
  // and a `cancelled` guard, matching server-status-pill: state only updates
  // from the async callback, never synchronously in the effect body.
  React.useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(
          `/api/admin/performance/series?range=${rangeKey}`,
          { cache: "no-store" },
        );
        if (cancelled) return;
        if (!res.ok) {
          setStale(true);
          return;
        }
        const body = (await res.json()) as ServerMetrics;
        if (cancelled) return;
        setMetrics(body);
        setStale(false);
      } catch {
        if (!cancelled) setStale(true);
      }
    }

    void load();
    let timer: number | undefined;
    if (live) {
      const interval = rangeKey === "live" ? 5_000 : 30_000;
      timer = window.setInterval(load, interval);
    }
    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
    };
  }, [rangeKey, live]);

  const samples = metrics?.samples ?? [];
  const current = samples.length ? samples[samples.length - 1]! : BLANK;
  const recent = samples.slice(-32);
  const plan = METRIC_RANGE_PLANS[rangeKey];
  const tpsSupported = metrics?.tpsSupported ?? false;
  const loaderLabel = metrics?.loaderLabel ?? "Unknown loader";
  const isLiveStreaming = live && rangeKey === "live";

  const health = deriveHealth(
    current,
    samples.length > 0,
    data.performance?.resources.onlineCpus ?? null,
  );
  const incidents = React.useMemo(
    () => toIncidents(data.operations),
    [data.operations],
  );

  const meta = stale
    ? "reconnecting…"
    : metrics?.newestSampleAt
      ? `updated ${relTime(metrics.newestSampleAt)} · ${loaderLabel}`
      : `sampling every ~5s · ${loaderLabel}`;

  // admin-rpc unreachable for everything: a single honest banner, not a wall
  // of empty panels.
  if (!metrics && !data.performance) {
    return (
      <div className="rounded-block border border-warning/60 bg-warning/5 p-6">
        <p className="font-display text-base text-foreground">
          Performance data unavailable
        </p>
        <p className="mt-1 text-sm text-text-muted">
          admin-rpc didn&apos;t answer. Live tick health, resources, and history return once the
          privileged service is reachable.
        </p>
      </div>
    );
  }

  return (
    <div>
      <PerfToolbar
        rangeKey={rangeKey}
        onRange={setRangeKey}
        live={live}
        onLive={setLive}
        health={health.tone}
        healthLabel={health.label}
        meta={meta}
      />

      {samples.length === 0 && (
        <div className="mb-4 rounded-block border border-dashed border-border-strong bg-muted/20 px-4 py-3 text-sm text-text-muted">
          History is still collecting. The sampler writes a point every ~5 seconds — the first ones
          appear within a few seconds of a fresh deploy.
        </div>
      )}

      <div className="flex flex-col gap-4">
        <HeroVitals
          current={current}
          recent={recent}
          tpsSupported={tpsSupported}
          loaderLabel={loaderLabel}
          perf={data.performance}
          disk={data.disk}
        />

        <MemoryBudgetPanel budget={data.performance?.memoryBudget} />

        <TickStreamPanel
          series={samples}
          current={current}
          rangeLabel={plan.label}
          axis={plan.axis}
          live={isLiveStreaming}
          metric={metric}
          onMetric={setMetric}
          tpsSupported={tpsSupported}
          loaderLabel={loaderLabel}
        />

        <div className="grid gap-4 lg:grid-cols-2">
          <CpuPanel
            series={samples}
            current={current}
            axis={plan.axis}
            cores={data.performance?.resources.onlineCpus ?? null}
          />
          <MemoryPanel series={samples} current={current} axis={plan.axis} />
        </div>

        <SparkProfilerPanel spark={data.spark} readOnly={loadoutsManaged} />

        <div className="grid gap-4 lg:grid-cols-2">
          <LoadPanel current={current} worldLoad={metrics?.worldLoad ?? null} />
          <NetworkPanel series={samples} current={current} />
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <StoragePanel disk={data.disk} snapshots={data.snapshots} />
          <BackupsPanel snapshots={data.snapshots} />
        </div>

        <IncidentsPanel items={incidents} />
      </div>

      {data.performance?.tips && data.performance.tips.length > 0 && (
        <OptimizationTips tips={data.performance.tips} />
      )}
    </div>
  );
}

function OptimizationTips({
  tips,
}: {
  tips: NonNullable<PerformanceConsoleData["performance"]>["tips"];
}) {
  return (
    <section className="mt-4 rounded-block border border-border-strong bg-card p-4 shadow-(--shadow-block-md)">
      <header className="mb-3 flex items-center gap-2">
        <span className="font-mono text-2xs text-(--accent)">09</span>
        <h2 className="font-display text-sm text-foreground">
          Optimization tips
        </h2>
        <span className="h-px flex-1 bg-border-strong/60" />
        <span className="font-mono text-2xs text-text-faint">from this server&apos;s config</span>
      </header>
      <ul className="flex flex-col gap-2.5">
        {tips.map((tip) => (
          <li
            key={tip.id}
            className="flex gap-3 rounded-block border border-border-strong bg-muted/30 p-3 shadow-(--shadow-block-sm)"
          >
            <span
              className="mt-1 size-2 shrink-0 rounded-[1px]"
              style={{
                background:
                  tip.severity === "critical"
                    ? C.danger
                    : tip.severity === "warning"
                      ? C.warn
                      : C.faint,
              }}
            />
            <div className="min-w-0 flex-1">
              <span className="font-display text-sm text-foreground">
                {tip.title}
              </span>
              <p className="mt-1 text-sm text-text-muted">{tip.detail}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function deriveHealth(
  s: MetricSample,
  hasData: boolean,
  cores: number | null,
): { tone: HealthTone; label: string } {
  if (!hasData) return { tone: "offline", label: "No telemetry yet" };
  const memPct =
    s.memUsedBytes != null && s.memLimitBytes ? s.memUsedBytes / s.memLimitBytes : null;
  // cpuPercent is all-cores: judge it against the host's capacity, not a flat
  // 100, so a healthy multi-core load doesn't read as "degraded" forever.
  const cpuFrac =
    s.cpuPercent != null && cores && cores > 0 ? s.cpuPercent / (cores * 100) : null;
  const cpuCritical =
    cpuFrac != null ? cpuFrac > 0.97 : s.cpuPercent != null && s.cpuPercent > 95;
  const cpuDegraded =
    cpuFrac != null ? cpuFrac > 0.9 : s.cpuPercent != null && s.cpuPercent > 85;
  const critical =
    (s.tps1 != null && s.tps1 < 15) ||
    (s.msptAvg != null && s.msptAvg > 50) ||
    cpuCritical ||
    (memPct != null && memPct > 0.95);
  if (critical) return { tone: "offline", label: "Critical · investigating" };
  const degraded =
    (s.tps1 != null && s.tps1 < 19) ||
    cpuDegraded ||
    (memPct != null && memPct > 0.85);
  if (degraded) return { tone: "warning", label: "Degraded performance" };
  return { tone: "online", label: "All systems nominal" };
}
