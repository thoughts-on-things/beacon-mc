"use client";

import * as React from "react";
import {
  Calendar,
  Hash,
  Plus,
  ShieldCheck,
  Tag,
  TriangleAlert,
} from "lucide-react";

import { createInvite, type InviteActionState } from "@/lib/actions/invites";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import { CopyButton } from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";

const initialInviteActionState: InviteActionState = {
  ok: false,
  error: "",
};

export function InviteCreateForm() {
  const [state, formAction, pending] = React.useActionState(
    createInvite,
    initialInviteActionState,
  );

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle>Create invite code</CardTitle>
        <CardDescription>
          A short code anyone can enter at /join: set a label, expiration, and
          whether redemption needs your manual approval.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form action={formAction} className="flex flex-col gap-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[1.5fr_repeat(3,1fr)_auto] lg:items-end">
            <Field
              label={
                <>
                  <Tag className="size-3.5" /> Label
                </>
              }
              htmlFor="invite-label"
              hint="Optional: helps you remember what this code is for"
            >
              <Input
                id="invite-label"
                name="label"
                type="text"
                maxLength={80}
                placeholder="e.g. Cousin Sam"
              />
            </Field>

            <Field
              label={
                <>
                  <Calendar className="size-3.5" /> Expires
                </>
              }
              htmlFor="invite-expires"
            >
              <NativeSelect
                id="invite-expires"
                name="expiresInDays"
                defaultValue="7"
              >
                <option value="1">1 day</option>
                <option value="7">7 days</option>
                <option value="30">30 days</option>
                <option value="90">90 days</option>
                <option value="never">Never</option>
              </NativeSelect>
            </Field>

            <Field
              label={
                <>
                  <Hash className="size-3.5" /> Max uses
                </>
              }
              htmlFor="invite-uses"
            >
              <Input
                id="invite-uses"
                type="number"
                name="maxUses"
                min={1}
                max={500}
                defaultValue={1}
              />
            </Field>

            <Field
              label={
                <>
                  <ShieldCheck className="size-3.5" /> Approval
                </>
              }
              htmlFor="invite-approval"
            >
              <NativeSelect
                id="invite-approval"
                name="approvalMode"
                defaultValue="manual"
              >
                <option value="manual">Manual</option>
                <option value="auto_approve">Auto approve</option>
              </NativeSelect>
            </Field>

            <Button type="submit" disabled={pending} className="lg:self-end">
              <Plus />
              {pending ? "Creating…" : "Create code"}
            </Button>
          </div>
        </form>

        {state.ok ? (
          <div className="mt-5 flex flex-col gap-3 rounded-block border border-success/40 bg-success/10 p-3 text-sm sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <p className="font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-success">
                Invite code
              </p>
              <p className="mt-1 font-mono text-xl font-semibold tracking-widest text-accent-foreground">
                {state.inviteCode}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <CopyButton value={state.inviteCode} variant="secondary" size="sm" />
              <CopyButton
                value={state.inviteUrl}
                label="Copy link"
                variant="ghost"
                size="sm"
              />
            </div>
          </div>
        ) : state.error ? (
          <p className="mt-5 inline-flex items-start gap-2 rounded-block border border-destructive/45 bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{state.error}</span>
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
