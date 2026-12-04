import Link from "next/link";
import {
  ArrowRight,
  Cable,
  Download,
  Package,
  Play,
  RefreshCw,
  Rocket,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";

import { getActiveLoadoutId } from "@beacon/shared/loadouts-service";
import { clientPackLoaderLabel } from "@beacon/shared/client-pack";
import {
  Badge,
  Button,
  CopyButton,
  LauncherPreview,
  Mono,
  SectionLabel,
} from "@thoughts-on-things/beacon-ui";
import { db } from "@/db/client";
import { requireApprovedUser } from "@/lib/auth-guards";
import { getServerInfo } from "@/lib/server-info";
import { buildJoinInstructionsModel } from "@/lib/join-access-policy";
import {
  getServedLoadout,
  isClientPackConfigured,
  loadoutToClientPack,
} from "@/lib/client-pack";
import { allDownloadsHref, launcherBinaryHref } from "@/lib/launcher-download";
import { AppChrome } from "@/components/app-chrome";

export const dynamic = "force-dynamic";

// How the launcher gets you in-game, member-tuned. Mirrors the Atlas download
// page's "how it works" so the story is identical wherever a player meets it.
const STEPS: { title: string; body: string }[] = [
  {
    title: "Download & install",
    body: "Grab the launcher for macOS or Windows — it's code-signed and installs in seconds. Your platform is detected automatically.",
  },
  {
    title: "Sign in with Microsoft",
    body: "Your real Minecraft account. The launcher mints the game session locally and never shares your tokens.",
  },
  {
    title: "Hit Play on this server",
    body: "The launcher installs the matching client, mods, loader, and Java, then drops you straight into the game.",
  },
];

const FEATURES: { icon: LucideIcon; title: string; body: string }[] = [
  {
    icon: Rocket,
    title: "One-click play",
    body: "No manual mod installs, no loader setup, no version juggling. Click Play, the launcher does the rest.",
  },
  {
    icon: RefreshCw,
    title: "Always in sync",
    body: "This server's loadout is the source of truth. When the host updates mods or settings, your next launch matches.",
  },
  {
    icon: ShieldCheck,
    title: "Safe by design",
    body: "Mods are hash-verified and install into one folder you can wipe anytime. Nothing touches your system Minecraft.",
  },
];

// The member-facing downloads hub: the desktop launcher (the recommended way to
// play) plus this server's client mod pack. The launcher binaries live on the
// Atlas — `launcherBinaryHref()` streams the right platform first-party, so
// nothing here depends on the (private) source repo.
export default async function DownloadsPage() {
  const me = await requireApprovedUser();
  const info = getServerInfo();
  const joinModel = buildJoinInstructionsModel(me.profile, info);

  // The pack tracks the live loadout, so it always matches the build players join.
  const activeId = getActiveLoadoutId(db);
  const loadout = activeId ? getServedLoadout(db, activeId) : null;
  const pack = loadout ? loadoutToClientPack(loadout) : null;
  const hasPack = isClientPackConfigured(pack) && pack && activeId;

  return (
    <AppChrome me={me} joinModel={joinModel}>
      <div className="flex flex-col gap-12 sm:gap-14">
        {/* ── Hero ──────────────────────────────────────────────
            A self-contained dark canvas (its own glow + dot grid) so it reads
            as the page's banner without stacking on the app shell's `.app-bg`
            glow and muddying. Mirrors the Atlas /download hero, contained to
            the member app's card rhythm. */}
        <section className="relative overflow-hidden rounded-block border border-border-strong bg-muted shadow-(--shadow-block-md)">
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "radial-gradient(760px 540px at 82% 34%, rgba(70,201,122,0.07), transparent 62%), radial-gradient(680px 460px at 4% 110%, rgba(94,200,232,0.06), transparent 60%)",
            }}
            aria-hidden
          />
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundImage:
                "radial-gradient(rgba(210,190,150,0.06) 1px, transparent 1px)",
              backgroundSize: "32px 32px",
              maskImage:
                "radial-gradient(ellipse 85% 78% at 60% 28%, black, transparent 82%)",
              WebkitMaskImage:
                "radial-gradient(ellipse 85% 78% at 60% 28%, black, transparent 82%)",
            }}
            aria-hidden
          />

          <div className="relative grid grid-cols-1 items-center gap-10 p-6 sm:p-9 lg:grid-cols-[1fr_minmax(0,560px)] lg:gap-8 lg:p-12">
            {/* Left: copy + CTA. */}
            <div className="flex max-w-xl flex-col items-start">
              <div className="flex items-center gap-2.5">
                <Mono>Beacon Launcher</Mono>
                <Badge tone="primary" size="sm">
                  Recommended
                </Badge>
              </div>
              <h1 className="mt-4 font-display text-3xl leading-[1.05] text-foreground sm:text-5xl">
                One click. You&apos;re in.
              </h1>
              <p className="mt-5 text-pretty text-sm leading-relaxed text-text-muted sm:text-base">
                Sign in once with Microsoft and hit Play. The launcher installs
                the right client, mods, loader, and Java for this server — then
                drops you straight into the game. No setup, no version hunting.
              </p>

              <div className="mt-8 flex flex-col items-start gap-3">
                <div className="flex flex-wrap gap-2.5">
                  <Button asChild size="lg">
                    <a href={launcherBinaryHref()}>
                      <Download className="size-4" aria-hidden />
                      Download the launcher
                    </a>
                  </Button>
                  <Button asChild size="lg" variant="outline">
                    <a
                      href={allDownloadsHref()}
                      target="_blank"
                      rel="noreferrer"
                    >
                      All platforms
                      <ArrowRight className="size-4" aria-hidden />
                    </a>
                  </Button>
                </div>
                <p className="flex items-center gap-2 text-xs text-text-faint">
                  <Download className="size-3.5" aria-hidden />
                  macOS &amp; Windows — your platform is detected automatically.
                  Linux coming later.
                </p>
              </div>
            </div>

            {/* Right: the live launcher window, shared with the Atlas. */}
            <div className="w-full">
              <LauncherPreview compact />
            </div>
          </div>
        </section>

        {/* ── This server ───────────────────────────────────────
            The beacon-specific half: the client pack tracking this server's
            live loadout, and the raw connection details. */}
        <section className="flex flex-col gap-8">
          <SectionLabel index="01" label="This server" />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {hasPack ? (
              <div className="surface flex flex-col gap-5 p-6">
                <div className="flex items-center gap-2.5">
                  <span className="grid size-9 shrink-0 place-items-center rounded-block border border-primary/55 bg-primary/15 text-primary">
                    <Package aria-hidden className="size-4" />
                  </span>
                  <h2 className="font-display text-lg text-foreground">
                    This server&apos;s mods
                  </h2>
                </div>
                <p className="text-sm leading-relaxed text-text-muted">
                  {pack.summary?.trim()
                    ? pack.summary
                    : "The recommended client mods for the current server build, packed for a one-click import into any launcher."}
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone="neutral">
                    {clientPackLoaderLabel(pack.loader)}
                    {pack.loaderVersion ? ` ${pack.loaderVersion}` : ""}
                  </Badge>
                  <Badge tone="neutral">Minecraft {pack.mcVersion}</Badge>
                  <Badge tone="neutral">
                    {pack.mods.length} {pack.mods.length === 1 ? "mod" : "mods"}
                  </Badge>
                </div>
                <div className="mt-auto flex flex-col gap-3">
                  <Button asChild size="md" variant="secondary">
                    <a href={`/i/${activeId}/download`} download>
                      <Download className="size-4" aria-hidden />
                      Download mod pack
                    </a>
                  </Button>
                  <p className="text-xs leading-relaxed text-text-faint">
                    A small <span className="font-mono">.mrpack</span>{" "}
                    for Prism, the Modrinth app, or any launcher that imports
                    Modrinth packs — only needed if you&apos;re not using the
                    Beacon Launcher.
                  </p>
                </div>
              </div>
            ) : (
              <div className="surface flex flex-col gap-5 p-6">
                <div className="flex items-center gap-2.5">
                  <span className="grid size-9 shrink-0 place-items-center rounded-block border border-border-strong bg-secondary/50 text-text-secondary">
                    <Cable aria-hidden className="size-4" />
                  </span>
                  <h2 className="font-display text-lg text-foreground">
                    No mod pack needed
                  </h2>
                </div>
                <p className="text-sm leading-relaxed text-text-muted">
                  This server runs vanilla, or its client pack isn&apos;t set up
                  yet. Join with any client — just add the server address.
                </p>
                <div className="mt-auto">
                  <Button asChild size="md" variant="secondary">
                    <Link href="/install-guide">
                      Connection details
                      <ArrowRight className="size-4" aria-hidden />
                    </Link>
                  </Button>
                </div>
              </div>
            )}

            {/* Connection card: the raw address, copyable, for any client. */}
            <div className="surface flex flex-col gap-5 p-6">
              <div className="flex items-center gap-2.5">
                <span className="grid size-9 shrink-0 place-items-center rounded-block border border-border-strong bg-secondary/50 text-text-secondary">
                  <Play aria-hidden className="size-4 fill-current" />
                </span>
                <h2 className="font-display text-lg text-foreground">
                  Connect directly
                </h2>
              </div>
              <p className="text-sm leading-relaxed text-text-muted">
                Already set up? Add this address under Multiplayer in any client
                to join.
              </p>
              <div className="flex flex-col gap-2">
                <span className="font-mono text-2xs uppercase tracking-[0.18em] text-text-faint">
                  Server address
                </span>
                <div className="flex items-center justify-between gap-3 rounded-block border border-border-strong bg-muted/70 px-3 py-2.5">
                  <span className="truncate font-mono text-sm text-text-secondary">
                    {info.address}
                  </span>
                  <CopyButton
                    value={info.address}
                    variant="ghost"
                    size="sm"
                    iconOnly
                  />
                </div>
              </div>
              <div className="mt-auto flex flex-wrap items-center gap-1.5">
                <Badge tone="neutral">Minecraft {info.versionLabel}</Badge>
              </div>
            </div>
          </div>
        </section>

        {/* ── How it works ──────────────────────────────────────── */}
        <section className="flex flex-col gap-8">
          <SectionLabel index="02" label="How it works" />
          <div className="grid gap-4 sm:grid-cols-3">
            {STEPS.map((step, i) => (
              <div key={step.title} className="surface flex flex-col gap-3 p-6">
                <span className="grid size-9 place-items-center rounded-block border border-primary/55 bg-primary/15 font-display text-sm font-semibold text-primary">
                  {i + 1}
                </span>
                <h3 className="font-display text-base text-foreground">
                  {step.title}
                </h3>
                <p className="text-sm leading-relaxed text-text-muted">
                  {step.body}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* ── Why the launcher ──────────────────────────────────── */}
        <section className="flex flex-col gap-8">
          <SectionLabel index="03" label="Why the launcher" />
          <div className="grid gap-4 sm:grid-cols-3">
            {FEATURES.map((feature) => (
              <div key={feature.title} className="surface flex gap-4 p-6">
                <span className="grid size-9 shrink-0 place-items-center rounded-block border border-primary/55 bg-primary/15 text-primary">
                  <feature.icon className="size-4" aria-hidden />
                </span>
                <div className="flex flex-col gap-1.5">
                  <h3 className="font-display text-base text-foreground">
                    {feature.title}
                  </h3>
                  <p className="text-sm leading-relaxed text-text-muted">
                    {feature.body}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* ── CTA ───────────────────────────────────────────────── */}
        <section
          className="surface flex flex-wrap items-center justify-between gap-6 p-7 sm:p-9"
          style={{
            borderColor: "rgba(70,201,122,0.4)",
            background:
              "linear-gradient(135deg, rgba(70,201,122,0.10), transparent 60%), var(--color-card)",
          }}
        >
          <div className="max-w-md">
            <h2 className="font-display text-xl leading-snug text-foreground sm:text-2xl">
              New here?
            </h2>
            <p className="mt-2.5 text-sm leading-relaxed text-text-muted">
              The full setup guide walks you through installing, signing in, and
              joining this server step by step.
            </p>
          </div>
          <Button asChild size="lg" variant="outline">
            <Link href="/install-guide">
              Full setup guide
              <ArrowRight className="size-4" aria-hidden />
            </Link>
          </Button>
        </section>
      </div>
    </AppChrome>
  );
}
