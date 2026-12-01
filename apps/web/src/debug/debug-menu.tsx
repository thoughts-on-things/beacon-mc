import type { ReactNode } from "react";
import { isDebugMode } from "./is-debug";
import { DEBUG_PERSONAS, DEBUG_INVITES } from "./personas";
import { signInAsPersona } from "./debug-actions";

/**
 * Floating dev affordance for the beacon-dev stack: jump straight into the
 * onboarding flow via a seeded invite, or switch impersonation persona
 * through a real sign-in. Server component — renders nothing in any
 * environment that doesn't set `BEACON_DEBUG_MENU=1`.
 */
export function DebugMenu() {
  if (!isDebugMode()) return null;

  return (
    <div className="fixed bottom-3 left-3 z-[60] flex max-w-[calc(100vw-1.5rem)] flex-wrap items-center gap-1 rounded-block border-2 border-amber-500/60 bg-amber-950/90 px-2 py-1 font-pixel text-[10px] uppercase tracking-[0.14em] text-amber-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.18),inset_0_-2px_0_rgba(0,0,0,0.5),0_4px_0_rgba(0,0,0,0.35)]">
      <span className="px-1 text-amber-400">debug</span>

      <Divider />
      {DEBUG_INVITES.map((invite) => (
        <LinkPill
          key={invite.id}
          href={`/join?code=${encodeURIComponent(invite.code)}`}
        >
          {invite.chipLabel}
        </LinkPill>
      ))}
      <LinkPill href="/api/og/invite" target="_blank" title="Preview invite OG image">
        og
      </LinkPill>

      <Divider />
      {DEBUG_PERSONAS.map((persona) => (
        <form key={persona.key} action={signInAsPersona}>
          <input type="hidden" name="key" value={persona.key} />
          <button
            type="submit"
            className="rounded-[1px] px-2 py-0.5 text-amber-200 transition-colors hover:bg-amber-900/60 hover:text-amber-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-300"
          >
            {persona.key}
          </button>
        </form>
      ))}
    </div>
  );
}

function Divider() {
  return <span className="text-amber-300/70">·</span>;
}

function LinkPill({
  href,
  children,
  title,
  target,
}: {
  href: string;
  children: ReactNode;
  title?: string;
  target?: string;
}) {
  return (
    <a
      href={href}
      title={title}
      target={target}
      className="rounded-[1px] px-2 py-0.5 text-amber-200 transition-colors hover:bg-amber-900/60 hover:text-amber-100"
    >
      {children}
    </a>
  );
}
