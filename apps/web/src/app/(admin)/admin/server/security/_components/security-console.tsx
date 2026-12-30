"use client";

import * as React from "react";
import {
  AlertTriangle,
  Ban,
  Check,
  Eye,
  EyeOff,
  Gavel,
  Info,
  Radar,
  ShieldAlert,
  ShieldCheck,
  ShieldHalf,
  Undo2,
} from "lucide-react";

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  EmptyState,
  Field,
  Input,
  Mono,
  SubmitButton,
  Table,
  TableScroll,
  TBody,
  TD,
  TH,
  THead,
  TR,
  cn,
} from "@thoughts-on-things/beacon-ui";

import {
  banIp,
  banPlayer,
  pardonIp,
  pardonPlayer,
  setNetworkHardening,
  setStealthMode,
  type SecurityActionResult,
} from "@/lib/actions/security";
import { ManagedSettingLink, managedPanelStyle } from "@/components/managed-settings";
import type { SecurityConsoleData } from "../_data";

type Action = (
  prev: SecurityActionResult | null,
  formData: FormData,
) => Promise<SecurityActionResult>;

type CheckStatus = "pass" | "warn" | "risk" | "info";

const STATUS_META: Record<
  CheckStatus,
  { icon: React.ComponentType<{ className?: string }>; tone: string; ring: string }
> = {
  pass: { icon: Check, tone: "text-success", ring: "border-success/40 bg-success/10" },
  warn: { icon: AlertTriangle, tone: "text-warning", ring: "border-warning/45 bg-warning/10" },
  risk: { icon: ShieldAlert, tone: "text-destructive", ring: "border-destructive/45 bg-destructive/10" },
  info: { icon: Info, tone: "text-text-muted", ring: "border-border-strong bg-muted/40" },
};

export function SecurityConsole({
  data,
  stealthManaged,
}: {
  data: SecurityConsoleData;
  stealthManaged: boolean;
}) {
  const { posture, connections, banlist } = data;
  const bannedIps = new Set((banlist?.ips ?? []).map((s) => s.toLowerCase()));

  return (
    <div className="space-y-6">
      {posture ? <ControlsRow posture={posture} stealthManaged={stealthManaged} /> : null}
      {posture ? <PostureGrid checks={posture.checks} /> : <UnavailableCard what="security posture" />}
      <ConnectionsCard data={connections} bannedIps={bannedIps} />
      <BanlistCard data={banlist} />
    </div>
  );
}

// --- Top controls: the two actionable toggles -----------------------------

function ControlsRow({
  posture,
  stealthManaged,
}: {
  posture: NonNullable<SecurityConsoleData["posture"]>;
  stealthManaged: boolean;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <ToggleCard
        icon={<Radar className="size-4" />}
        title="Stealth mode"
        on={posture.stealth}
        onLabel="Hidden from scanners"
        offLabel="Discoverable"
        body={
          posture.stealth
            ? "The server doesn't answer status pings, so crawlers and scanners can't fingerprint it. Friends connect by address as usual."
            : "The server answers status pings — it shows in server lists and to internet scanners. Friends can still join either way."
        }
        action={stealthManaged ? null : setStealthMode}
        toggleKey="enable"
        confirm={{
          title: posture.stealth ? "Leave stealth mode?" : "Enable stealth mode?",
          description:
            "Applying restarts the server — everyone online will be disconnected briefly.",
          confirmLabel: posture.stealth ? "Disable stealth" : "Enable stealth",
          pendingLabel: "Restarting…",
        }}
      />
      <ToggleCard
        icon={<ShieldHalf className="size-4" />}
        title="Network hardening"
        on={posture.networkHardening}
        pending={posture.networkHardeningPending}
        onLabel="Enforced"
        offLabel="Off"
        body={
          posture.networkHardening
            ? "Beacon enforces Paper's anti-DoS packet & spam limiters and tightens the connection throttle to blunt login floods."
            : "Paper's anti-DoS limits aren't enforced by Beacon — a packet-spam crash or login flood is easier to land."
        }
        action={setNetworkHardening}
        toggleKey="enabled"
        confirm={{
          title: posture.networkHardening
            ? "Turn off network hardening?"
            : "Turn on network hardening?",
          description:
            "Applying restarts the server so it re-reads paper-global.yml — players disconnect briefly.",
          confirmLabel: posture.networkHardening ? "Turn off" : "Turn on",
          pendingLabel: "Restarting…",
        }}
      />
    </div>
  );
}

function ToggleCard({
  icon,
  title,
  on,
  pending = false,
  onLabel,
  offLabel,
  body,
  action,
  toggleKey,
  confirm,
}: {
  icon: React.ReactNode;
  title: string;
  on: boolean;
  pending?: boolean;
  onLabel: string;
  offLabel: string;
  body: string;
  action: Action | null;
  toggleKey: string;
  confirm: { title: string; description: string; confirmLabel: string; pendingLabel: string };
}) {
  return (
    <Card className={action ? undefined : managedPanelStyle}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <span className={cn("text-primary")}>{icon}</span>
          {title}
          {pending ? (
            <Badge tone="warning" size="sm" className="ml-auto">
              Pending restart
            </Badge>
          ) : (
            <Badge tone={on ? "success" : "muted"} size="sm" className="ml-auto">
              {on ? onLabel : offLabel}
            </Badge>
          )}
        </CardTitle>
        <CardDescription>{body}</CardDescription>
      </CardHeader>
      <CardContent>
        {action ? (
          <ConfirmAction
            action={action}
            hidden={{ [toggleKey]: on ? "false" : "true" }}
            trigger={on ? `Disable` : `Enable`}
            triggerVariant={on ? "outline" : "primary"}
            icon={icon}
            title={confirm.title}
            description={confirm.description}
            confirmLabel={confirm.confirmLabel}
            pendingLabel={confirm.pendingLabel}
            confirmVariant={on ? "secondary" : "primary"}
          />
        ) : <ManagedSettingLink />}
      </CardContent>
    </Card>
  );
}

// --- Posture grid ----------------------------------------------------------

function PostureGrid({
  checks,
}: {
  checks: NonNullable<SecurityConsoleData["posture"]>["checks"];
}) {
  const attention = checks.filter((c) => c.status === "warn" || c.status === "risk").length;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldCheck className="size-4 text-primary" />
          Posture
          <Badge tone={attention === 0 ? "success" : "warning"} size="sm" className="ml-auto">
            {attention === 0
              ? "All clear"
              : `${attention} need${attention === 1 ? "s" : ""} attention`}
          </Badge>
        </CardTitle>
        <CardDescription>
          What&apos;s protecting this server right now, and where it could be tightened.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-2.5 sm:grid-cols-2">
          {checks.map((c) => {
            const meta = STATUS_META[c.status];
            const Icon = meta.icon;
            return (
              <li
                key={c.id}
                className="flex gap-3 rounded-block border border-border bg-card/60 p-3"
              >
                <span
                  className={cn(
                    "grid size-8 shrink-0 place-items-center rounded-block border",
                    meta.ring,
                  )}
                >
                  <Icon className={cn("size-4", meta.tone)} />
                </span>
                <div className="min-w-0">
                  <p className="font-display text-sm font-semibold text-foreground">
                    {c.title}
                  </p>
                  <p className="mt-0.5 text-xs leading-relaxed text-text-muted">{c.detail}</p>
                  {c.hint ? (
                    <p className="mt-1 text-2xs font-medium uppercase tracking-wide text-text-faint">
                      → {c.hint}
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

// --- Connections (reveal IP + ban) ----------------------------------------

function ConnectionsCard({
  data,
  bannedIps,
}: {
  data: SecurityConsoleData["connections"];
  bannedIps: Set<string>;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Radar className="size-4 text-primary" />
          Recent connections
        </CardTitle>
        <CardDescription>
          Who and what reached the server, captured from the log. IPs are hidden in the shared
          console and revealed here only on demand.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!data ? (
          <UnavailableInline what="connections" />
        ) : !data.ipLoggingEnabled ? (
          <EmptyState
            icon={<EyeOff />}
            title="Connection IP logging is off"
            description="Player IPs aren't being logged, so there's nothing to reveal or ban by address. Set LOG_IPS=TRUE in Server config to capture them — banning by player still works below."
          />
        ) : data.connections.length === 0 ? (
          <EmptyState
            icon={<Radar />}
            title="No connections captured yet"
            description="Connection attempts will appear here as players and scanners reach the server."
          />
        ) : (
          <TableScroll>
            <Table>
              <THead>
                <TR>
                  <TH>Player</TH>
                  <TH>Address</TH>
                  <TH>Type</TH>
                  <TH className="text-right">Seen</TH>
                  <TH className="text-right">Last</TH>
                  <TH className="text-right">Action</TH>
                </TR>
              </THead>
              <TBody>
                {data.connections.map((c) => (
                  <ConnectionRow
                    key={`${c.mcUsername}:${c.ip}`}
                    conn={c}
                    banned={bannedIps.has(c.ip.toLowerCase())}
                  />
                ))}
              </TBody>
            </Table>
          </TableScroll>
        )}
      </CardContent>
    </Card>
  );
}

function ConnectionRow({
  conn,
  banned,
}: {
  conn: NonNullable<SecurityConsoleData["connections"]>["connections"][number];
  banned: boolean;
}) {
  const [revealed, setRevealed] = React.useState(false);
  return (
    <TR>
      <TD className="font-medium text-foreground">{conn.mcUsername}</TD>
      <TD>
        <span className="inline-flex items-center gap-1.5">
          {revealed ? (
            <Mono className="text-sm">{conn.ip}</Mono>
          ) : (
            <span className="font-mono text-sm tracking-widest text-text-faint">•••.•••.•••.•••</span>
          )}
          <button
            type="button"
            onClick={() => setRevealed((v) => !v)}
            className="text-text-faint transition-colors hover:text-foreground"
            aria-label={revealed ? "Hide IP address" : "Reveal IP address"}
          >
            {revealed ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
          </button>
        </span>
      </TD>
      <TD>
        <Badge tone={conn.lastEvent === "attempt" ? "warning" : "muted"} size="sm">
          {conn.lastEvent === "attempt" ? "attempt" : "joined"}
        </Badge>
      </TD>
      <TD className="text-right tabular-nums text-text-muted">{conn.seenCount}</TD>
      <TD className="text-right text-text-muted">{relativeTime(conn.lastSeenAt)}</TD>
      <TD className="text-right">
        {banned ? (
          <Badge tone="danger" size="sm">
            <Ban className="size-3" /> banned
          </Badge>
        ) : (
          <ConfirmAction
            action={banIp}
            hidden={{ ip: conn.ip }}
            trigger="Ban IP"
            triggerVariant="ghost"
            icon={<Ban className="size-3.5" />}
            title={`Ban ${conn.ip}?`}
            description={`Blocks every connection from this address. ${conn.mcUsername} connected from it.`}
            confirmLabel="Ban IP"
            pendingLabel="Banning…"
            confirmVariant="destructive"
            reasonField
          />
        )}
      </TD>
    </TR>
  );
}

// --- Ban list management ---------------------------------------------------

function BanlistCard({ data }: { data: SecurityConsoleData["banlist"] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Ban className="size-4 text-primary" />
          Ban list
        </CardTitle>
        <CardDescription>
          Players and IP addresses currently blocked from the server.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-6 sm:grid-cols-2">
          <BanColumn
            title="Banned players"
            empty="No players banned."
            items={data?.players ?? []}
            pardon={pardonPlayer}
            field="mcUsername"
          />
          <BanColumn
            title="Banned IPs"
            empty="No IPs banned."
            items={data?.ips ?? []}
            pardon={pardonIp}
            field="ip"
          />
        </div>
        <div className="grid gap-3 border-t border-border pt-4 sm:grid-cols-2">
          <ManualBanForm
            action={banPlayer}
            field="mcUsername"
            label="Ban a player"
            placeholder="username"
            icon={<Gavel className="size-3.5" />}
          />
          <ManualBanForm
            action={banIp}
            field="ip"
            label="Ban an IP"
            placeholder="203.0.113.5"
            icon={<Ban className="size-3.5" />}
          />
        </div>
      </CardContent>
    </Card>
  );
}

function BanColumn({
  title,
  empty,
  items,
  pardon,
  field,
}: {
  title: string;
  empty: string;
  items: string[];
  pardon: Action;
  field: "mcUsername" | "ip";
}) {
  return (
    <div>
      <p className="mb-2 font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-text-faint">
        {title}
      </p>
      {items.length === 0 ? (
        <p className="text-xs text-text-faint">{empty}</p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((value) => (
            <li
              key={value}
              className="flex items-center justify-between gap-2 rounded-block border border-border bg-card/60 px-3 py-1.5"
            >
              <Mono className="truncate text-sm">{value}</Mono>
              <ConfirmAction
                action={pardon}
                hidden={{ [field]: value }}
                trigger="Pardon"
                triggerVariant="ghost"
                icon={<Undo2 className="size-3.5" />}
                title={`Pardon ${value}?`}
                description="Removes the ban so they can connect again."
                confirmLabel="Pardon"
                pendingLabel="Pardoning…"
                confirmVariant="secondary"
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ManualBanForm({
  action,
  field,
  label,
  placeholder,
  icon,
}: {
  action: Action;
  field: "mcUsername" | "ip";
  label: string;
  placeholder: string;
  icon: React.ReactNode;
}) {
  const [state, formAction] = React.useActionState(action, null);
  return (
    <form action={formAction} className="space-y-1.5">
      <Field label={label} htmlFor={`ban-${field}`}>
        <div className="flex gap-2">
          <Input id={`ban-${field}`} name={field} placeholder={placeholder} required />
          <SubmitButton variant="secondary" pendingLabel="…">
            {icon}
            Ban
          </SubmitButton>
        </div>
      </Field>
      {state && !state.ok ? <InlineError>{state.error}</InlineError> : null}
    </form>
  );
}

// --- Shared confirm dialog -------------------------------------------------

function ConfirmAction({
  action,
  hidden,
  trigger,
  triggerVariant = "secondary",
  icon,
  title,
  description,
  confirmLabel,
  pendingLabel,
  confirmVariant = "secondary",
  reasonField = false,
}: {
  action: Action;
  hidden: Record<string, string>;
  trigger: React.ReactNode;
  triggerVariant?: React.ComponentProps<typeof Button>["variant"];
  icon?: React.ReactNode;
  title: string;
  description: string;
  confirmLabel: string;
  pendingLabel: string;
  confirmVariant?: React.ComponentProps<typeof Button>["variant"];
  reasonField?: boolean;
}) {
  // No auto-close effect: on success the action revalidates this route, which
  // re-renders the parent and unmounts this trigger (the banned row flips to a
  // "banned" badge, a pardoned entry leaves the list), closing the dialog. On
  // error the dialog stays open and shows the message inline.
  const [open, setOpen] = React.useState(false);
  const [state, formAction] = React.useActionState(action, null);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={triggerVariant} size="sm">
          {icon}
          {trigger}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form action={formAction} className="space-y-4">
          {Object.entries(hidden).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {reasonField ? (
            <Field label="Reason" htmlFor="ban-reason" optional>
              <Input id="ban-reason" name="reason" maxLength={200} placeholder="optional" />
            </Field>
          ) : null}
          {state && !state.ok ? <InlineError>{state.error}</InlineError> : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancel
              </Button>
            </DialogClose>
            <SubmitButton variant={confirmVariant} pendingLabel={pendingLabel}>
              {icon}
              {confirmLabel}
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// --- Small shared bits -----------------------------------------------------

function InlineError({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-block border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
      {children}
    </p>
  );
}

function UnavailableCard({ what }: { what: string }) {
  return (
    <Card>
      <CardContent className="py-6">
        <UnavailableInline what={what} />
      </CardContent>
    </Card>
  );
}

function UnavailableInline({ what }: { what: string }) {
  return (
    <p className="text-sm text-text-muted">
      Couldn&apos;t load {what} — the backend may be unreachable. It&apos;ll appear once the
      connection recovers.
    </p>
  );
}

function relativeTime(ms: number): string {
  const diff = Date.now() - ms;
  if (diff < 60_000) return "just now";
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
