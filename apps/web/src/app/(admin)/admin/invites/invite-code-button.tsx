"use client";

import * as React from "react";
import { KeyRound, RefreshCcw, TriangleAlert } from "lucide-react";

import { rotateInviteCode } from "@/lib/actions/invites";
import { cn } from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import { CopyButton } from "@thoughts-on-things/beacon-ui";

interface Props {
  inviteId: string;
}

export function InviteCodeButton({ inviteId }: Props) {
  const [pending, startTransition] = React.useTransition();
  const [inviteCode, setInviteCode] = React.useState("");
  const [inviteUrl, setInviteUrl] = React.useState("");
  const [error, setError] = React.useState("");
  const codeRef = React.useRef<HTMLInputElement>(null);

  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={pending}
          onClick={() => {
            setError("");
            startTransition(async () => {
              const result = await rotateInviteCode(inviteId);
              if (!result.ok) {
                setInviteCode("");
                setInviteUrl("");
                setError(result.error);
                return;
              }
              setInviteCode(result.inviteCode);
              setInviteUrl(result.inviteUrl);
            });
          }}
        >
          {inviteCode ? <RefreshCcw /> : <KeyRound />}
          {pending ? "Generating…" : inviteCode ? "Rotate code" : "Generate code"}
        </Button>
        {inviteCode ? (
          <CopyButton value={inviteCode} label="Copy code" size="sm" />
        ) : null}
      </div>
      {inviteCode ? (
        <input
          ref={codeRef}
          readOnly
          value={inviteCode}
          aria-label="Invite code"
          onFocus={(event) => event.currentTarget.select()}
          className={cn(
            "w-28 border-0 bg-transparent p-0",
            "font-mono text-sm font-semibold tracking-widest text-primary outline-none",
            "focus-visible:text-text-secondary",
          )}
        />
      ) : null}
      {inviteUrl ? (
        <CopyButton
          value={inviteUrl}
          label="Copy prefilled link"
          variant="ghost"
          size="sm"
        />
      ) : null}
      {error ? (
        <span className="inline-flex items-center gap-1 text-2xs text-destructive">
          <TriangleAlert className="size-3" aria-hidden /> {error}
        </span>
      ) : null}
    </div>
  );
}
