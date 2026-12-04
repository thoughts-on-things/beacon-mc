"use client";

import * as React from "react";
import {
  Check,
  Crown,
  Gavel,
  ShieldX,
  UserMinus,
  UserRoundCheck,
} from "lucide-react";

import {
  approveUser,
  demoteUserToPlayer,
  promoteUserToAdmin,
  revokeUser,
  setOperatorOptOut,
  type PeopleActionResult,
} from "@/lib/actions/people";
import { FormAlert } from "@/components/form-alert";
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  SubmitButton,
} from "@thoughts-on-things/beacon-ui";

type Role = "admin" | "player";
type Status = "pending" | "approved" | "revoked";
type PeopleServerAction = (
  state: PeopleActionResult | null,
  formData: FormData,
) => Promise<PeopleActionResult>;

export function PeopleRowActions({
  userId,
  name,
  role,
  status,
  hasVerifiedMinecraftIdentity,
  isCurrentUser,
  canRemoveAdmin,
  mcOpOptOut,
}: {
  userId: string;
  name: string;
  role: Role;
  status: Status;
  hasVerifiedMinecraftIdentity: boolean;
  isCurrentUser: boolean;
  canRemoveAdmin: boolean;
  mcOpOptOut: boolean;
}) {
  const actions: React.ReactNode[] = [];

  if (isCurrentUser) {
    actions.push(
      <Badge key="you" tone="primary" size="sm">
        You
      </Badge>,
    );
  }

  if (status === "pending") {
    actions.push(
      hasVerifiedMinecraftIdentity ? (
        <InlineAction
          key="approve"
          action={approveUser}
          userId={userId}
          icon={<Check />}
          label="Approve"
          pendingLabel="Approving..."
        />
      ) : (
        <Badge key="needs-login" tone="muted" size="sm">
          needs login
        </Badge>
      ),
    );
  }

  if (status === "approved" && role === "player") {
    actions.push(
      <ConfirmAction
        key="promote"
        action={promoteUserToAdmin}
        userId={userId}
        triggerLabel="Make admin"
        title={`Make ${name} an admin?`}
        description="Admins can approve people, manage invites, change server settings, trigger backups, and perform privileged server actions."
        confirmLabel="Make admin"
        pendingLabel="Promoting..."
        icon={<Crown />}
      />,
    );
  }

  if (status === "approved" && role === "admin" && !isCurrentUser) {
    actions.push(
      <ConfirmAction
        key="demote"
        action={demoteUserToPlayer}
        userId={userId}
        triggerLabel="Remove admin"
        title={`Remove ${name}'s admin access?`}
        description="They will stay approved for the Minecraft server, but they will lose access to admin pages and privileged server controls."
        confirmLabel="Remove admin"
        pendingLabel="Updating..."
        icon={<UserMinus />}
        disabled={!canRemoveAdmin}
        disabledReason="Last admin"
      />,
    );
  }

  if (status === "approved" && role === "admin" && hasVerifiedMinecraftIdentity) {
    actions.push(
      <OpToggleAction key="op" userId={userId} optOut={mcOpOptOut} />,
    );
  }

  if (status !== "revoked" && !isCurrentUser) {
    actions.push(
      <ConfirmAction
        key="revoke"
        action={revokeUser}
        userId={userId}
        triggerLabel="Revoke"
        title={`Revoke ${name}'s access?`}
        description="They will lose web access and the allowlist reconciler will remove their Minecraft name from the server."
        confirmLabel="Revoke"
        pendingLabel="Revoking..."
        icon={<ShieldX />}
        variant="destructive"
        disabled={role === "admin" && !canRemoveAdmin}
        disabledReason="Last admin"
      />,
    );
  }

  if (actions.length === 0) {
    return <span className="text-xs text-text-faint">No actions</span>;
  }

  return <div className="flex flex-wrap justify-end gap-2">{actions}</div>;
}

function InlineAction({
  action,
  userId,
  icon,
  label,
  pendingLabel,
}: {
  action: PeopleServerAction;
  userId: string;
  icon: React.ReactNode;
  label: string;
  pendingLabel: string;
}) {
  const [state, formAction] = React.useActionState<PeopleActionResult | null, FormData>(
    action,
    null,
  );

  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="userId" value={userId} />
      <SubmitButton variant="secondary" size="sm" pendingLabel={pendingLabel}>
        {icon}
        {label}
      </SubmitButton>
      {state && !state.ok ? <FormAlert tone="error">{state.error}</FormAlert> : null}
    </form>
  );
}

// Inline toggle for an admin's in-game operator opt-out. Lower-stakes than the
// access controls (op level is re-grantable, and Beacon reconciles it either
// way), so no confirm dialog — just a one-click flip that nudges the op
// reconciler.
function OpToggleAction({
  userId,
  optOut,
}: {
  userId: string;
  optOut: boolean;
}) {
  const [state, formAction] = React.useActionState<PeopleActionResult | null, FormData>(
    setOperatorOptOut,
    null,
  );

  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="userId" value={userId} />
      <input type="hidden" name="optOut" value={optOut ? "false" : "true"} />
      <SubmitButton variant="ghost" size="sm" pendingLabel="Updating...">
        <Gavel />
        {optOut ? "Make in-game op" : "Remove in-game op"}
      </SubmitButton>
      {state && !state.ok ? <FormAlert tone="error">{state.error}</FormAlert> : null}
    </form>
  );
}

function ConfirmAction({
  action,
  userId,
  triggerLabel,
  title,
  description,
  confirmLabel,
  pendingLabel,
  icon,
  variant = "secondary",
  disabled = false,
  disabledReason,
}: {
  action: PeopleServerAction;
  userId: string;
  triggerLabel: string;
  title: string;
  description: string;
  confirmLabel: string;
  pendingLabel: string;
  icon: React.ReactNode;
  variant?: "secondary" | "destructive";
  disabled?: boolean;
  disabledReason?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [state, formAction] = React.useActionState<PeopleActionResult | null, FormData>(
    action,
    null,
  );

  if (disabled) {
    return (
      <Button variant="ghost" size="sm" disabled title={disabledReason}>
        {icon}
        {disabledReason ?? triggerLabel}
      </Button>
    );
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={variant} size="sm">
          {icon}
          {triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form action={formAction}>
          <input type="hidden" name="userId" value={userId} />
          <DialogHeader>
            <p className="inline-flex w-fit items-center gap-1.5 rounded-block border border-primary/40 bg-primary/10 px-2.5 py-1 font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-primary shadow-(--shadow-block-sm)">
              <UserRoundCheck className="size-3.5" aria-hidden />
              Access control
            </p>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {state && !state.ok ? (
            <div className="mt-2">
              <FormAlert tone="error">{state.error}</FormAlert>
            </div>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancel
              </Button>
            </DialogClose>
            <SubmitButton
              variant={variant}
              pendingLabel={pendingLabel}
            >
              {icon}
              {confirmLabel}
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
