import fs from "node:fs";
import path from "node:path";
import { ImageResponse } from "next/og";
import { formatDistance, formatPlaytime } from "@beacon/shared/leaderboard-service";
import { startOfUtcWeek } from "@beacon/shared/summary-service";
import { OG, OG_SIZE, OgFrame, OgGlobe, OgMark, rgba } from "@thoughts-on-things/beacon-ui/og";

import { getChroniclePageData } from "@/lib/chronicle";
import { chronicleWeekExists } from "@/lib/summary";
import { readChronicleMapImage } from "@/lib/chronicle-map";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

let pixelifyData: ArrayBuffer | null = null;
let interData: ArrayBuffer | null = null;

function fonts() {
  pixelifyData ??= fs.readFileSync(
    path.join(process.cwd(), "public", "fonts", "PixelifySans-Bold.ttf"),
  ).buffer as ArrayBuffer;
  interData ??= fs.readFileSync(
    path.join(process.cwd(), "public", "fonts", "Inter-Regular.ttf"),
  ).buffer as ArrayBuffer;
  return [
    { name: "Pixelify", data: pixelifyData, weight: 700 as const, style: "normal" as const },
    { name: "Inter", data: interData, weight: 400 as const, style: "normal" as const },
  ];
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ week: string }> },
) {
  const me = await getCurrentUser();
  if (!me || me.profile.status !== "approved") {
    return new Response("Not found", { status: 404 });
  }
  const { week } = await params;
  if (!DATE_RE.test(week) || startOfUtcWeek(week) !== week) {
    return new Response("Not found", { status: 404 });
  }
  if (!chronicleWeekExists(week)) return new Response("Not found", { status: 404 });
  const data = getChroniclePageData(week);
  const mapBytes = await readChronicleMapImage();
  const mapDataUrl = mapBytes
    ? `data:image/png;base64,${mapBytes.toString("base64")}`
    : null;

  return new ImageResponse(
    <ChronicleCard data={data} mapDataUrl={mapDataUrl} />,
    {
      ...OG_SIZE,
      fonts: fonts(),
      headers: { "Cache-Control": "private, no-store" },
    },
  );
}

function ChronicleCard({
  data,
  mapDataUrl,
}: {
  data: ReturnType<typeof getChroniclePageData>;
  mapDataUrl: string | null;
}) {
  const chronicle = data.chronicle;
  const totals = chronicle.players.reduce(
    (sum, player) => ({
      playtime: sum.playtime + player.deltas.playTimeTicks,
      distance: sum.distance + player.deltas.distanceCm,
    }),
    { playtime: 0, distance: 0 },
  );
  const headline = chronicle.totalAdvancements >= 8
    ? "The world gave up some of its secrets."
    : chronicle.activePlayerCount >= 4
      ? "Everyone found their way back home."
      : chronicle.activePlayerCount > 0
        ? "Another week became part of the world."
        : "A quiet week, waiting to be written.";

  return (
    <OgFrame>
      {mapDataUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={mapDataUrl}
          alt=""
          width={570}
          height={630}
          style={{
            position: "absolute",
            right: 0,
            top: 0,
            width: 570,
            height: 630,
            objectFit: "cover",
            opacity: 0.64,
            zIndex: 0,
          }}
        />
      ) : (
        <OgGlobe view={{ lat: 18, lon: -34, cx: 1010, cy: 318, r: 286 }} />
      )}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background:
            `linear-gradient(90deg, ${OG.bg} 0%, ${OG.bg} 51%, ${rgba(OG.bg, 0.82)} 68%, ${rgba(OG.bg, 0.2)} 100%)`,
          zIndex: 1,
        }}
      />
      <div
        style={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          width: "100%",
          height: "100%",
          padding: "54px 60px",
          zIndex: 2,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <OgMark size={34} />
            <span style={{ fontFamily: "Pixelify", fontSize: 24, letterSpacing: 4, color: OG.textSecondary }}>
              BEACON
            </span>
          </div>
          <div
            style={{
              display: "flex",
              padding: "8px 14px",
              border: `1px solid ${rgba(OG.accent, 0.4)}`,
              background: rgba(OG.accent, 0.12),
              color: OG.accentLight,
              fontFamily: "Pixelify",
              fontSize: 13,
              letterSpacing: 3,
              borderRadius: 3,
            }}
          >
            WEEKLY CHRONICLE
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", flex: 1, width: 720 }}>
          <div style={{ display: "flex", fontFamily: "Inter", fontSize: 18, color: OG.accent }}>
            {data.world?.name ?? "Our world"} · {formatRange(chronicle.weekStart, chronicle.weekEnd)}
          </div>
          <div
            style={{
              display: "flex",
              marginTop: 18,
              fontFamily: "Pixelify",
              fontSize: 56,
              lineHeight: 1.04,
              color: OG.text,
              maxWidth: 720,
            }}
          >
            {headline}
          </div>
          <div style={{ display: "flex", gap: 12, marginTop: 34 }}>
            <CardStat value={String(chronicle.activePlayerCount)} label="PLAYERS" />
            <CardStat value={formatPlaytime(totals.playtime)} label="TOGETHER" />
            <CardStat value={String(chronicle.totalAdvancements)} label="DISCOVERIES" />
            <CardStat value={formatDistance(totals.distance)} label="TRAVELED" />
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: `1px solid ${OG.lineStrong}`,
            paddingTop: 18,
            fontFamily: "Inter",
            fontSize: 16,
            color: OG.textFaint,
          }}
        >
          <span>A week from our Minecraft world, remembered by Beacon.</span>
          <span>{chronicle.daysRecorded}/7 days recorded</span>
        </div>
      </div>
    </OgFrame>
  );
}

function CardStat({ value, label }: { value: string; label: string }) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: 150,
        padding: "13px 15px",
        border: `1px solid ${OG.lineStrong}`,
        background: rgba(OG.panel, 0.88),
        borderRadius: 7,
      }}
    >
      <span style={{ fontFamily: "Pixelify", fontSize: 25, color: OG.text }}>{value}</span>
      <span style={{ marginTop: 5, fontFamily: "Inter", fontSize: 11, letterSpacing: 2, color: OG.textFaint }}>{label}</span>
    </div>
  );
}

function formatRange(start: string, end: string): string {
  const fmt = (date: string) =>
    new Date(`${date}T00:00:00.000Z`).toLocaleDateString("en-US", {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
    });
  return `${fmt(start)} – ${fmt(end)}`;
}
