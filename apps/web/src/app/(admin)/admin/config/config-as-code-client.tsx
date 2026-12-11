"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { KeyRound, Loader2, Plus, Trash2, TriangleAlert, Unlock } from "lucide-react";

import { Button, CopyButton, Input, NativeSelect } from "@thoughts-on-things/beacon-ui";
import {
  createApiToken,
  deleteApiToken,
  releaseManagedSections,
  type MintApiTokenResult,
  type SimpleResult,
} from "@/lib/actions/config-as-code";
import { useHydrated } from "@/lib/use-hydrated";

export type ApiTokenView = {
  id: string;
  label: string;
  scope: "read" | "admin";
  ownerName: string | null;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
};

// Mint, show once, revoke. The token is stored as a hash, so the card that
// shows it has to say plainly that it won't be shown again.
export function ApiTokens({ tokens, atCap }: { tokens: ApiTokenView[]; atCap: boolean }) {
  const [minted, mintAction] = useActionState<MintApiTokenResult | null, FormData>(
    createApiToken,
    null,
  );

  return (
    <div className="space-y-4">
      {minted?.ok ? (
        <div className="rounded-lg border border-primary/45 bg-primary/10 p-4">
          <div className="flex items-center gap-2">
            <KeyRound className="size-4 shrink-0 text-primary" aria-hidden />
            <p className="font-display text-sm font-semibold text-foreground">
              Token for {minted.label}
            </p>
          </div>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Copy it now: this is the only time it&rsquo;s shown. Store it as a secret
            (for GitHub Actions, a repository secret named BEACON_API_TOKEN).
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-block border border-border-strong bg-card px-3 py-2 font-mono text-xs text-foreground">
              {minted.token}
            </code>
            <CopyButton value={minted.token} />
          </div>
        </div>
      ) : null}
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
          This beacon has reached the token limit. Revoke one below to add another.
        </p>
      ) : (
        <form action={mintAction} className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1.5">
            <span className="font-pixel text-2xs uppercase tracking-[0.14em] text-text-faint">
              Name
            </span>
            <Input
              name="label"
              placeholder="GitHub Actions"
              maxLength={120}
              required
              className="w-56"
              spellCheck={false}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="font-pixel text-2xs uppercase tracking-[0.14em] text-text-faint">
              Access
            </span>
            <NativeSelect name="scope" defaultValue="admin" className="w-44">
              <option value="admin">Plan and apply</option>
              <option value="read">Read-only (plan)</option>
            </NativeSelect>
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="font-pixel text-2xs uppercase tracking-[0.14em] text-text-faint">
              Expires
            </span>
            <NativeSelect name="expiresInDays" defaultValue="90" className="w-36">
              <option value="30">In 30 days</option>
              <option value="90">In 90 days</option>
              <option value="365">In a year</option>
              <option value="0">Never</option>
            </NativeSelect>
          </label>
          <MintButton />
        </form>
      )}

      {tokens.length > 0 ? (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {tokens.map((token) => (
            <TokenRow key={token.id} token={token} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No API tokens yet.</p>
      )}
    </div>
  );
}

function TokenRow({ token }: { token: ApiTokenView }) {
  const [result, revokeAction] = useActionState<SimpleResult | null, FormData>(
    deleteApiToken,
    null,
  );
  const local = useHydrated();
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <p className="truncate text-sm text-foreground">
          {token.label}
          {token.scope === "read" ? <span className="ml-2 text-2xs text-text-faint">read-only</span> : null}
        </p>
        <p className="font-mono text-2xs text-text-faint">
          {token.ownerName ? `${token.ownerName} · ` : ""}added {formatDay(token.createdAt, local)}
          {" · "}
          {token.lastUsedAt ? `last used ${formatDay(token.lastUsedAt, local)}` : "never used"}
          {" · "}
          {token.expiresAt ? `expires ${formatDay(token.expiresAt, local)}` : "no expiry"}
        </p>
        {result && !result.ok ? (
          <p role="alert" className="mt-1 text-2xs text-destructive">
            {result.error}
          </p>
        ) : null}
      </div>
      <form action={revokeAction}>
        <input type="hidden" name="id" value={token.id} />
        <PendingButton icon={<Trash2 />} label="Revoke" />
      </form>
    </li>
  );
}

export function ReleaseManagedButton() {
  const [result, action] = useActionState<SimpleResult | null, FormData>(
    releaseManagedSections,
    null,
  );
  return (
    <form action={action} className="space-y-2">
      <PendingButton icon={<Unlock />} label="Edit in the dashboard instead" variant="outline" />
      <p className="text-2xs text-text-faint">
        Unlocks every section now. Applying a file that still lists them under
        manage locks them again.
      </p>
      {result && !result.ok ? (
        <p role="alert" className="text-2xs text-destructive">
          {result.error}
        </p>
      ) : null}
    </form>
  );
}

function MintButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" disabled={pending}>
      {pending ? <Loader2 className="animate-(--animate-block-spin)" /> : <Plus />}
      {pending ? "Creating…" : "Create token"}
    </Button>
  );
}

function PendingButton({
  icon,
  label,
  variant = "ghost",
}: {
  icon: React.ReactNode;
  label: string;
  variant?: "ghost" | "outline";
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variant} size="sm" disabled={pending}>
      {pending ? <Loader2 className="animate-(--animate-block-spin)" /> : icon}
      {label}
    </Button>
  );
}

// UTC/en-US until hydrated, so the server HTML matches; the viewer's own
// zone and locale after.
function formatDay(ms: number, local: boolean): string {
  return new Date(ms).toLocaleDateString(local ? undefined : "en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: local ? undefined : "UTC",
  });
}
