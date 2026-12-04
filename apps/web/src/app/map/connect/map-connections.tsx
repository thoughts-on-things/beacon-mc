"use client";

import * as React from "react";
import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { ExternalLink, KeyRound, Loader2, Plus, Trash2, TriangleAlert } from "lucide-react";

import { Button, CopyButton, Input, Mono } from "@thoughts-on-things/beacon-ui";
import {
  createMapClientToken,
  createVantagePairingLink,
  deleteMapClientToken,
  type MintResult,
  type PairingLinkResult,
  type RevokeResult,
} from "@/lib/actions/map-clients";
import { useHydrated } from "@/lib/use-hydrated";

export type Connection = {
  id: string;
  label: string | null;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
};

// A player's own list of desktop map connections: mint one, see the token
// once, revoke any of them.
//
// The token is rendered exactly once, in the response that created it — it is
// stored only as a hash, so there is no "show it again". The UI has to say so
// plainly, because the alternative is a player closing the card and assuming
// they can come back for it.
export function MapConnections({
  connections,
  atCap,
}: {
  connections: Connection[];
  atCap: boolean;
}) {
  const [pairing, pairAction] = useActionState<PairingLinkResult | null, FormData>(
    createVantagePairingLink,
    null,
  );
  const [minted, mintAction] = useActionState<MintResult | null, FormData>(
    createMapClientToken,
    null,
  );

  React.useEffect(() => {
    if (pairing?.ok) window.location.assign(pairing.link);
  }, [pairing]);

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-primary/45 bg-primary/10 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-display text-sm font-semibold text-foreground">
              Connect Vantage Desktop
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Open Vantage, confirm this server, and stream every available dimension.
            </p>
          </div>
          <form action={pairAction}>
            <PairButton />
          </form>
        </div>
        {pairing && !pairing.ok ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {pairing.error}
          </p>
        ) : null}
        {pairing?.ok ? (
          <p className="mt-3 text-xs text-muted-foreground">
            Nothing happened?{" "}
            <a className="text-primary underline" href={pairing.link}>
              Try opening Vantage again
            </a>
            . This one-time link expires in two minutes.
          </p>
        ) : null}
      </div>

      <details className="rounded-lg border border-border px-4 py-3">
        <summary className="cursor-pointer text-sm font-medium text-foreground">
          Advanced: connect with an address and token
        </summary>
        <div className="mt-4 space-y-4">
          {minted?.ok ? <MintedToken token={minted.token} label={minted.label} /> : null}
          {minted && !minted.ok ? (
            <p
              role="alert"
              className="inline-flex items-center gap-2 rounded-block border border-destructive/55 bg-destructive/15 px-3 py-2 text-sm text-destructive"
            >
              <TriangleAlert className="size-4 shrink-0" aria-hidden />
              {minted.error}
            </p>
          ) : null}

          {atCap ? (
            <p className="text-sm text-muted-foreground">
              You&rsquo;ve reached the limit for map connections. Remove one below
              to add another.
            </p>
          ) : (
            <form action={mintAction} className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1.5">
                <span className="font-pixel text-2xs uppercase tracking-[0.14em] text-text-faint">
                  Name this device
                </span>
                <Input
                  name="label"
                  placeholder="Laptop"
                  maxLength={120}
                  className="w-56"
                  spellCheck={false}
                />
              </label>
              <MintButton />
            </form>
          )}
        </div>
      </details>

      {connections.length > 0 ? (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {connections.map((connection) => (
            <ConnectionRow key={connection.id} connection={connection} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          No connected devices yet. Use the button above to pair Vantage.
        </p>
      )}
    </div>
  );
}

function PairButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" disabled={pending}>
      {pending ? (
        <Loader2 className="animate-(--animate-block-spin)" />
      ) : (
        <ExternalLink />
      )}
      {pending ? "Opening…" : "Open in Vantage"}
    </Button>
  );
}

function MintedToken({ token, label }: { token: string; label: string | null }) {
  return (
    <div className="rounded-lg border border-primary/45 bg-primary/10 p-4">
      <div className="flex items-center gap-2">
        <KeyRound className="size-4 shrink-0 text-primary" aria-hidden />
        <p className="font-display text-sm font-semibold text-foreground">
          {label ? `Token for ${label}` : "Your new connection token"}
        </p>
      </div>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Copy it now — this is the only time it&rsquo;s shown. It&rsquo;s stored
        as a hash, so nobody, including an admin, can read it back. Lost one?
        Remove it and make another.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Mono className="min-w-0 flex-1 truncate rounded-block border border-border-strong bg-card px-3 py-2 text-xs">
          {token}
        </Mono>
        <CopyButton value={token} />
      </div>
    </div>
  );
}

function ConnectionRow({ connection }: { connection: Connection }) {
  const [result, revokeAction] = useActionState<RevokeResult | null, FormData>(
    deleteMapClientToken,
    null,
  );
  const local = useHydrated();

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <p className="truncate text-sm text-foreground">
          {connection.label ?? "Unnamed connection"}
        </p>
        <p className="font-mono text-2xs text-text-faint">
          added {formatDay(connection.createdAt, local)} · last used{" "}
          {formatDay(connection.lastSeenAt, local)} · expires{" "}
          {formatDay(connection.expiresAt, local)}
        </p>
        {result && !result.ok ? (
          <p role="alert" className="mt-1 text-2xs text-destructive">
            {result.error}
          </p>
        ) : null}
      </div>
      <form action={revokeAction}>
        <input type="hidden" name="id" value={connection.id} />
        <RevokeButton />
      </form>
    </li>
  );
}

function MintButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" disabled={pending}>
      {pending ? (
        <Loader2 className="animate-(--animate-block-spin)" />
      ) : (
        <Plus />
      )}
      {pending ? "Creating…" : "Create connection"}
    </Button>
  );
}

function RevokeButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="ghost" size="sm" disabled={pending}>
      {pending ? (
        <Loader2 className="animate-(--animate-block-spin)" />
      ) : (
        <Trash2 />
      )}
      Remove
    </Button>
  );
}

// UTC/en-US until hydrated, so the server HTML matches; the viewer's own
// zone and locale after.
function formatDay(ms: number, local: boolean): string {
  return new Date(ms).toLocaleDateString(local ? undefined : "en-US", {
    month: "short",
    day: "numeric",
    timeZone: local ? undefined : "UTC",
  });
}
