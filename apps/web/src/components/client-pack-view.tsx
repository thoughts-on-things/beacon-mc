import type { ReactNode } from "react";
import { Boxes, Download, Package, Rocket, Wrench } from "lucide-react";

import {
  clientPackLoaderLabel,
  type ClientModEntry,
  type ClientPack,
} from "@beacon/shared/client-pack";
import { Badge } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import { SectionLabel } from "@thoughts-on-things/beacon-ui";
import { cn } from "@thoughts-on-things/beacon-ui";

import { isBeaconLaunchable } from "@/lib/client-pack";
import { PlayCta } from "./play-cta";

// The player-facing install guide for one loadout's client pack. Shared by
// the signed-in `/install-guide` (active loadout) and the public
// `/i/[loadoutId]` share link so both render identically. Presentational
// only: the caller resolves the pack + the download href.
//
// The page guides players to the Beacon Launcher first — one Play and you're
// in — and keeps the other routes (import the .mrpack, build a profile by
// hand) as clearly-separated, lower-emphasis sections below. The pack overview
// leads with Play alone; the `.mrpack` download lives down in its own path, not
// elbow-to-elbow with the primary action.
export function ClientPackView({
  pack,
  address,
  downloadHref,
  beaconOrigin,
  loadoutId,
  requiresLauncherHandoff = false,
  launcherDownloadHref,
}: {
  pack: ClientPack;
  address: string;
  downloadHref: string;
  beaconOrigin: string;
  /** When set, offer a one-click "Play in Beacon" deep link to the launcher. */
  loadoutId?: string;
  /** Whether the loadout is member-only, so the Play button routes through the
   *  same-origin `/launcher/play` pre-check (the launcher self-authorizes). */
  requiresLauncherHandoff?: boolean;
  /** Where to get the desktop launcher (the Atlas download page), shown beside
   *  the one-click Play button for players who don't have it yet. */
  launcherDownloadHref?: string;
}) {
  // The one-click `.mrpack` needs a pinned loader build; without it the
  // manifest's loader dependency would be empty and launchers reject the
  // import. Fall back to the manual path until the operator sets it.
  const oneClick = pack.loaderVersion.trim() !== "";
  // The Beacon Launcher can only one-click packs whose loader it resolves;
  // when it can, that's the route we lead with.
  const beaconLaunchable = !!loadoutId && isBeaconLaunchable(pack);
  const loader = clientPackLoaderLabel(pack.loader);
  const loaderBuild = pack.loaderVersion
    ? `${loader} ${pack.loaderVersion}`
    : loader;

  // Running ordinal so the section rail reads 01, 02, 03 no matter which paths
  // apply (a vanilla-ish pack with no launcher support starts straight at the
  // manual route).
  let n = 0;
  const nextIndex = () => String(++n).padStart(2, "0");

  // `#manual` (the Play menu's "other ways" anchor) lands on the first
  // non-launcher path: importing the pack when that exists, else the by-hand
  // build.
  const manualAnchorOnImport = oneClick;

  return (
    <div className="flex flex-col gap-12 sm:gap-14">
      <PackOverview
        pack={pack}
        downloadHref={downloadHref}
        beaconOrigin={beaconOrigin}
        oneClick={oneClick}
        beaconLaunchable={beaconLaunchable}
        loadoutId={loadoutId}
        requiresLauncherHandoff={requiresLauncherHandoff}
        launcherDownloadHref={launcherDownloadHref}
      />

      {beaconLaunchable ? (
        <PathSection index={nextIndex()} label="Beacon Launcher">
          <StepsCard
            recommended
            icon={<Rocket className="size-4" aria-hidden />}
            title="Play in one click"
            eyebrow="Recommended"
            eyebrowTone="primary"
            steps={[
              {
                title: "Get the launcher",
                body: launcherDownloadHref ? (
                  <>
                    Free for macOS &amp; Windows — already have it? Skip ahead.{" "}
                    <a
                      href={launcherDownloadHref}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium text-text-secondary underline-offset-4 hover:text-foreground hover:underline"
                    >
                      Download the Beacon Launcher →
                    </a>
                  </>
                ) : (
                  "Free for macOS & Windows — already have it? Skip ahead."
                ),
              },
              {
                title: "Press Play",
                body: "Hit Play above (or on this server's page) and the launcher installs the client, mods, loader, and Java for you.",
              },
              {
                title: "You're in",
                body: `It launches straight into ${address} — nothing else to set up.`,
              },
            ]}
          />
        </PathSection>
      ) : null}

      {oneClick ? (
        <PathSection
          index={nextIndex()}
          label="Import the pack"
          id={manualAnchorOnImport ? "manual" : undefined}
        >
          <StepsCard
            icon={<Boxes className="size-4" aria-hidden />}
            title="Any Modrinth launcher"
            eyebrow="Prism · Modrinth App"
            action={
              <Button asChild size="md" variant="secondary">
                <a href={downloadHref} download>
                  <Download />
                  Download pack
                </a>
              </Button>
            }
            steps={[
              {
                title: "Download the pack",
                body: "Grab the .mrpack file with the Download pack button above.",
              },
              {
                title: "Import it into your launcher",
                body: "In the Modrinth App, Prism Launcher, ATLauncher, MultiMC, or any launcher that imports Modrinth modpacks, choose Add instance → Import from file and pick the .mrpack. It installs the mods, the loader, and the right Minecraft version.",
              },
              {
                title: "Launch and connect",
                body: `Start the new instance, then add the server at ${address}.`,
              },
            ]}
          />
        </PathSection>
      ) : null}

      <PathSection
        index={nextIndex()}
        label="Manual setup"
        id={manualAnchorOnImport ? undefined : "manual"}
      >
        <StepsCard
          icon={<Wrench className="size-4" aria-hidden />}
          title="Build a profile by hand"
          eyebrow="Any launcher"
          steps={[
            {
              title: `Install ${loader}`,
              body: `Run the official ${loaderBuild} installer for Minecraft ${pack.mcVersion}, then create a profile that uses it.`,
            },
            {
              title: pack.mods.length > 0 ? "Add the mods" : "You're ready",
              body:
                pack.mods.length > 0
                  ? "Download each jar from the list below and drop it into that profile's mods folder. Install every Required mod; add Recommended ones as you like."
                  : "No extra mods are required beyond the loader itself.",
            },
            {
              title: "Launch and connect",
              body: `Start Minecraft with the ${loader} profile, then add the server at ${address}.`,
            },
          ]}
        />
      </PathSection>

      {pack.mods.length > 0 ? (
        <PathSection index={nextIndex()} label="What you'll install">
          <ModList mods={pack.mods} />
        </PathSection>
      ) : null}
    </div>
  );
}

// A guide path: a SectionLabel divider over its card. `id` makes it an anchor
// target (and adds the scroll offset so the sticky header doesn't clip it).
function PathSection({
  index,
  label,
  id,
  children,
}: {
  index: string;
  label: string;
  id?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className={cn("flex flex-col gap-6", id && "scroll-mt-24")}
    >
      <SectionLabel index={index} label={label} />
      {children}
    </section>
  );
}

// The "what you're installing" summary: pack identity, the spec strip, and the
// ONE primary action. When the launcher can run this pack we lead with Play and
// nothing else — the .mrpack download moves down into its own path so it never
// competes with the recommended route.
function PackOverview({
  pack,
  downloadHref,
  beaconOrigin,
  oneClick,
  beaconLaunchable,
  loadoutId,
  requiresLauncherHandoff,
  launcherDownloadHref,
}: {
  pack: ClientPack;
  downloadHref: string;
  beaconOrigin: string;
  oneClick: boolean;
  beaconLaunchable: boolean;
  loadoutId?: string;
  requiresLauncherHandoff: boolean;
  launcherDownloadHref?: string;
}) {
  const required = pack.mods.filter((m) => m.required).length;
  return (
    <div className="surface flex flex-col gap-5 p-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="grid size-9 shrink-0 place-items-center rounded-block border border-primary/55 bg-primary/15 text-primary">
            <Package aria-hidden className="size-4" />
          </span>
          <h2 className="font-display text-lg text-foreground">{pack.name}</h2>
          {pack.hash ? (
            <Badge tone="muted" size="sm" className="font-mono">
              build {pack.hash}
            </Badge>
          ) : null}
        </div>
        <p className="text-sm leading-relaxed text-text-muted">
          {pack.summary?.trim()
            ? pack.summary
            : "Recommended client mods for this server build."}
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-block border border-border-strong bg-border-strong sm:grid-cols-4">
        <SpecCell label="Minecraft" value={pack.mcVersion} />
        <SpecCell
          label="Loader"
          value={`${clientPackLoaderLabel(pack.loader)}${
            pack.loaderVersion ? ` ${pack.loaderVersion}` : ""
          }`}
        />
        <SpecCell label="Mods" value={String(pack.mods.length)} />
        <SpecCell
          label="Required"
          value={required > 0 ? String(required) : "None"}
        />
      </dl>

      {beaconLaunchable && loadoutId ? (
        <div className="flex flex-col gap-2.5">
          <PlayCta
            beaconOrigin={beaconOrigin}
            loadoutId={loadoutId}
            requiresHandoffToken={requiresLauncherHandoff}
            installsMods={pack.mods.length > 0}
            packDownloadHref={oneClick ? downloadHref : null}
            installGuideHref="#manual"
            launcherDownloadHref={launcherDownloadHref}
            menuAlign="start"
          />
          <p className="text-xs leading-relaxed text-text-faint">
            The Beacon Launcher installs everything and drops you straight in —
            the easiest way to play.
            {launcherDownloadHref ? (
              <>
                {" "}
                Don&apos;t have it yet?{" "}
                <a
                  href={launcherDownloadHref}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-text-secondary underline-offset-4 hover:text-foreground hover:underline"
                >
                  Get it free →
                </a>
              </>
            ) : null}{" "}
            Prefer another launcher? The routes below have you covered.
          </p>
        </div>
      ) : oneClick ? (
        <div className="flex flex-col gap-2.5">
          <Button asChild size="md">
            <a href={downloadHref} download>
              <Download />
              Download pack
            </a>
          </Button>
          <p className="text-xs leading-relaxed text-text-faint">
            A small .mrpack file: your launcher fetches the mods from it. Follow
            the steps below to import it.
          </p>
        </div>
      ) : (
        <p className="text-xs leading-relaxed text-text-faint">
          One-click install isn&apos;t ready yet — follow the manual steps
          below. (The server admin needs to set a loader version.)
        </p>
      )}
    </div>
  );
}

function SpecCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 bg-card px-3.5 py-2.5">
      <p className="font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-text-faint">
        {label}
      </p>
      <p className="mt-1 truncate font-display text-sm font-semibold text-foreground">
        {value}
      </p>
    </div>
  );
}

function ModList({ mods }: { mods: ClientModEntry[] }) {
  return (
    <div className="surface flex flex-col gap-4 p-6">
      <p className="text-sm leading-relaxed text-text-muted">
        Required mods are needed to play. Recommended mods are optional — add
        the ones you want. Each name links to its individual jar for a manual
        install.
      </p>
      <ul className="flex flex-col">
        {mods.map((mod, idx) => (
          <ModRow key={mod.projectId || mod.slug} mod={mod} first={idx === 0} />
        ))}
      </ul>
    </div>
  );
}

function ModRow({ mod, first }: { mod: ClientModEntry; first: boolean }) {
  return (
    <li
      className={cn(
        "flex items-start gap-3 py-3",
        !first && "border-t border-border/40",
      )}
    >
      {mod.iconUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={mod.iconUrl}
          alt=""
          width={36}
          height={36}
          loading="lazy"
          className="pixelated size-9 shrink-0 rounded-block bg-secondary/60 ring-1 ring-border-strong"
        />
      ) : (
        <span className="grid size-9 shrink-0 place-items-center rounded-block bg-secondary/60 text-text-muted ring-1 ring-border-strong">
          <Package className="size-4" aria-hidden />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {mod.downloadUrl ? (
            <a
              href={mod.downloadUrl}
              className="truncate text-sm font-semibold text-foreground hover:underline"
            >
              {mod.title}
            </a>
          ) : (
            <span className="truncate text-sm font-semibold text-foreground">
              {mod.title}
            </span>
          )}
          {mod.versionNumber ? (
            <span className="font-mono text-2xs text-text-faint">
              {mod.versionNumber}
            </span>
          ) : null}
          {mod.required ? (
            <Badge tone="warning" size="sm">
              Required
            </Badge>
          ) : (
            <Badge tone="muted" size="sm">
              Recommended
            </Badge>
          )}
        </div>
        {mod.reason.trim() ? (
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {mod.reason}
          </p>
        ) : null}
      </div>
    </li>
  );
}

// One install path rendered as a numbered route. `recommended` tints the card
// green to mark the route to take; the others stay plain surfaces so the
// hierarchy reads at a glance. `action` hangs a button (e.g. Download pack) in
// the header, beside the title.
function StepsCard({
  icon,
  eyebrow,
  eyebrowTone = "muted",
  title,
  steps,
  action,
  recommended = false,
}: {
  icon: ReactNode;
  eyebrow: string;
  eyebrowTone?: "primary" | "muted";
  title: string;
  steps: { title: string; body: ReactNode }[];
  action?: ReactNode;
  recommended?: boolean;
}) {
  return (
    <div
      className="surface flex flex-col gap-5 p-6"
      style={
        recommended
          ? {
              borderColor: "rgba(70,201,122,0.4)",
              background:
                "linear-gradient(135deg, rgba(70,201,122,0.08), transparent 55%), var(--color-card)",
            }
          : undefined
      }
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <span
          className={cn(
            "grid size-9 shrink-0 place-items-center rounded-block border shadow-(--shadow-block-sm)",
            recommended
              ? "border-primary/55 bg-primary/15 text-primary"
              : "border-border-strong bg-secondary/50 text-text-muted",
          )}
        >
          {icon}
        </span>
        <h3 className="font-display text-lg text-foreground">{title}</h3>
        <Badge tone={eyebrowTone} size="sm">
          {eyebrow}
        </Badge>
        {action ? <div className="ms-auto">{action}</div> : null}
      </div>
      <ol className="flex flex-col">
        {steps.map((step, idx) => (
          <li key={step.title} className="relative flex gap-3 pb-4 last:pb-0">
            {/* Connecting rail between step numerals: ties the sequence
                together so the path reads as one route, not three notes. */}
            {idx < steps.length - 1 ? (
              <span
                aria-hidden
                className="absolute left-3 top-7 h-[calc(100%-1.75rem)] w-px -translate-x-1/2 bg-border"
              />
            ) : null}
            <span className="grid size-6 shrink-0 place-items-center rounded-block border border-primary/40 bg-primary/10 font-display text-xs font-semibold tabular-nums text-accent-foreground shadow-(--shadow-block-sm)">
              {idx + 1}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-text-secondary">
                {step.title}
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                {step.body}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
