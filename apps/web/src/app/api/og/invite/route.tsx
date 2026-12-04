import fs from "fs";
import path from "path";
import { ImageResponse } from "next/og";
import {
  OG,
  OG_CACHE_CONTROL,
  OG_SIZE,
  OgFrame,
  OgGlobe,
  OgMark,
  rgba,
} from "@thoughts-on-things/beacon-ui/og";
import { getOnboardingSettings } from "@/lib/onboarding-settings";

// Node.js runtime: needed for fs.readFileSync (font loading) and DB access.
export const runtime = "nodejs";

// ---------------------------------------------------------------------------
// Font loading — read this app's public/fonts, cached per worker, registered
// as the "Pixelify" / "Inter" families the shared OG kit references.
// ---------------------------------------------------------------------------
let pixelifyData: ArrayBuffer | null = null;
let interData: ArrayBuffer | null = null;

function loadFonts() {
  if (!pixelifyData) {
    pixelifyData = fs.readFileSync(
      path.join(process.cwd(), "public", "fonts", "PixelifySans-Bold.ttf"),
    ).buffer as ArrayBuffer;
  }
  if (!interData) {
    interData = fs.readFileSync(
      path.join(process.cwd(), "public", "fonts", "Inter-Regular.ttf"),
    ).buffer as ArrayBuffer;
  }
  return [
    { name: "Pixelify", data: pixelifyData, weight: 700 as const, style: "normal" as const },
    { name: "Inter", data: interData, weight: 400 as const, style: "normal" as const },
  ];
}

// ---------------------------------------------------------------------------
// Route — the social preview for a server's invite-code page (iMessage,
// Discord, Slack…). The URL is stable and carries no code, so it caches safely.
// ---------------------------------------------------------------------------
export async function GET() {
  const settings = getOnboardingSettings();
  const serverName = settings.serverName ?? "Beacon";
  const description =
    settings.serverDescription ??
    "Private Minecraft server for approved friends.";

  const name = truncate(serverName, 32);
  const desc = truncate(description, 104);

  return new ImageResponse(<InviteCard name={name} description={desc} />, {
    ...OG_SIZE,
    fonts: loadFonts(),
    headers: { "Cache-Control": OG_CACHE_CONTROL },
  });
}

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------
function InviteCard({ name, description }: { name: string; description: string }) {
  return (
    <OgFrame>
      {/* Ambient globe, bleeding off-canvas to the right like the app hero. */}
      <OgGlobe view={{ lat: 14, lon: -38, cx: 968, cy: 318, r: 312 }} />

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          position: "relative",
          padding: "60px 64px",
          width: 720,
          height: "100%",
        }}
      >
        {/* Brand lockup + invite badge. */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 11 }}>
            <OgMark size={30} />
            <span
              style={{
                fontFamily: "Pixelify",
                fontSize: 24,
                color: OG.textSecondary,
                letterSpacing: 4,
              }}
            >
              BEACON
            </span>
          </div>
          <div
            style={{
              display: "flex",
              padding: "7px 15px",
              backgroundColor: rgba(OG.accent, 0.12),
              border: `1px solid ${rgba(OG.accent, 0.35)}`,
              borderRadius: 2,
              color: OG.accentLight,
              fontFamily: "Pixelify",
              fontSize: 13,
              letterSpacing: 3,
            }}
          >
            INVITE CODE
          </div>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            flex: 1,
            justifyContent: "center",
          }}
        >
          {/* Eyebrow. */}
          <div style={{ display: "flex", alignItems: "center", gap: 11 }}>
            <div
              style={{
                display: "flex",
                width: 26,
                height: 3,
                backgroundColor: OG.accent,
              }}
            />
            <span
              style={{
                fontFamily: "Pixelify",
                fontSize: 15,
                letterSpacing: 4,
                color: OG.accent,
              }}
            >
              ENTER YOUR CODE TO JOIN
            </span>
          </div>

          {/* Server name. */}
          <div
            style={{
              display: "flex",
              fontFamily: "Pixelify",
              fontSize: name.length > 18 ? 62 : 76,
              color: OG.text,
              lineHeight: 1.04,
              letterSpacing: 1,
              marginTop: 20,
            }}
          >
            {name}
          </div>

          {/* Description. */}
          <div
            style={{
              display: "flex",
              fontFamily: "Inter",
              fontSize: 23,
              color: OG.textMuted,
              lineHeight: 1.45,
              marginTop: 24,
              maxWidth: 560,
            }}
          >
            {description}
          </div>
        </div>

        {/* Footer. */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            borderTop: `1px solid ${OG.line}`,
            paddingTop: 20,
            fontFamily: "Inter",
            fontSize: 16,
            color: OG.textFaint,
          }}
        >
          Private Minecraft server — invite code required
        </div>
      </div>
    </OgFrame>
  );
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;
}
