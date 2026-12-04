"use client";

import * as React from "react";
import {
  AnimatePresence,
  LayoutGroup,
  motion,
  useReducedMotion,
} from "motion/react";
import {
  AlertCircle,
  CheckCheck,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
  Trash2,
  Wifi,
  WifiOff,
  Zap,
} from "lucide-react";

import { CHAT_BODY_MAX, readWebMeta, type ChatWebMeta } from "@beacon/shared/chat";
import type { ChatCursor, ChatMessage, ChatPage } from "@/lib/chat";
import { useHydrated } from "@/lib/use-hydrated";
import { usePoll } from "@/lib/use-poll";
import { writeChatLastSeen } from "@/lib/chat-last-seen";
import {
  Badge,
  Button,
  EASE_EMPHASIZED,
  EmptyState,
  PlayerFace,
  Skeleton,
  cn,
} from "@thoughts-on-things/beacon-ui";
import { skinSrc } from "@/lib/avatar";

const POLL_INTERVAL_MS = 4_000;
const COMPOSER_WARN_AT = CHAT_BODY_MAX - 60;

export type ChatRoomViewer = {
  userId: string;
  role: "admin" | "player";
  displayName: string;
  mcUsername: string | null;
};

type Props = {
  initial?: ChatPage | null;
  viewer: ChatRoomViewer;
  // Slot in the room header (next to the LIVE pill). The drawer fills this
  // with close + full-page links; the standalone page leaves it empty.
  headerActions?: React.ReactNode;
  // "card" wraps the room in a surface (use on a standalone page). "panel"
  // uses a flat fill so it looks native inside another container like a drawer.
  variant?: "card" | "panel";
};

type FetchState = {
  online: boolean;
  loadingOlder: boolean;
  oldestCursor: ChatCursor | null;
};

// Result handed back to the Composer so it can render a transient notice
// without the chat room having to render its own toast surface.
type SendOutcome =
  | { ok: true }
  | { ok: false; kind: "rate_limited"; retryAfterMs: number }
  | { ok: false; kind: "internal" };

export function ChatRoom({
  initial,
  viewer,
  headerActions,
  variant = "card",
}: Props) {
  // Newest-last for chronological rendering; the API returns newest-first.
  const [messages, setMessages] = React.useState<ChatMessage[]>(() =>
    initial ? [...initial.messages].reverse() : [],
  );
  const [state, setState] = React.useState<FetchState>({
    online: true,
    loadingOlder: false,
    oldestCursor: initial?.nextCursor ?? null,
  });
  const [bootstrapping, setBootstrapping] = React.useState<boolean>(!initial);
  const [pendingDeletes, setPendingDeletes] = React.useState<Set<string>>(
    () => new Set(),
  );
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const stuckToBottomRef = React.useRef(true);
  // Live handle on `messages` for the poll loop, so `tick` reads the newest
  // cursor without the polling effect re-subscribing: and re-arming its 4s
  // timer: every time a message arrives.
  const messagesRef = React.useRef(messages);
  React.useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // Stick to bottom only when the user is already there. Once they scroll up
  // to read older messages, new arrivals shouldn't yank them away.
  const handleScroll = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const slack = el.scrollHeight - el.scrollTop - el.clientHeight;
    stuckToBottomRef.current = slack < 80;
  }, []);

  React.useEffect(() => {
    if (!stuckToBottomRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    // Defer to next frame so newly-mounted rows are measured first.
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
  }, [messages]);

  // Persist the newest non-pending message id so the header chat drawer can
  // diff against it for the unread badge. Writes every time messages change
  // because the user is actively reading whatever's on screen.
  React.useEffect(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i]!;
      if (!msg.id.startsWith("pending-")) {
        writeChatLastSeen(msg);
        return;
      }
    }
  }, [messages]);

  // Bootstrap fetch when no initial page was provided (drawer mount).
  React.useEffect(() => {
    if (initial) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/chat?limit=100", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const page = (await res.json()) as ChatPage;
        if (cancelled) return;
        setMessages([...page.messages].reverse());
        setState((s) => ({ ...s, oldestCursor: page.nextCursor, online: true }));
      } catch {
        if (!cancelled) setState((s) => ({ ...s, online: false }));
      } finally {
        if (!cancelled) setBootstrapping(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initial]);

  // Polling delta-fetch. Uses the newest message we know as `after` so we
  // only pull the truly new rows, not the whole page. usePoll pauses the
  // loop while the tab is backgrounded and fetches once on return.
  usePoll(async () => {
    const msgs = messagesRef.current;
    const newest = msgs[msgs.length - 1];
    const params = new URLSearchParams();
    params.set("limit", "100");
    if (newest) {
      params.set("afterAt", newest.createdAt);
      params.set("afterId", newest.id);
    }
    try {
      const res = await fetch(`/api/chat?${params}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const page = (await res.json()) as ChatPage;
      if (page.messages.length > 0) {
        // Service returns newest-first; we render oldest-first.
        const incoming = [...page.messages].reverse();
        setMessages((prev) => mergeMessages(prev, incoming));
      }
      setState((s) => (s.online ? s : { ...s, online: true }));
    } catch {
      setState((s) => ({ ...s, online: false }));
    }
  }, POLL_INTERVAL_MS);

  const loadOlder = React.useCallback(async () => {
    if (state.loadingOlder || !state.oldestCursor) return;
    setState((s) => ({ ...s, loadingOlder: true }));
    const params = new URLSearchParams();
    params.set("limit", "50");
    params.set("beforeAt", state.oldestCursor.createdAt);
    params.set("beforeId", state.oldestCursor.id);
    try {
      const el = scrollRef.current;
      const beforeHeight = el?.scrollHeight ?? 0;
      const beforeTop = el?.scrollTop ?? 0;

      const res = await fetch(`/api/chat?${params}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const page = (await res.json()) as ChatPage;
      const older = [...page.messages].reverse();
      stuckToBottomRef.current = false;
      setMessages((prev) => mergeMessages(older, prev));
      setState((s) => ({
        ...s,
        loadingOlder: false,
        oldestCursor: page.nextCursor,
      }));

      // Preserve the user's reading position: after prepending older messages,
      // adjust scrollTop by the height delta so what they were reading stays
      // visually still.
      requestAnimationFrame(() => {
        const target = scrollRef.current;
        if (!target) return;
        const delta = target.scrollHeight - beforeHeight;
        target.scrollTop = beforeTop + delta;
      });
    } catch {
      setState((s) => ({ ...s, loadingOlder: false, online: false }));
    }
  }, [state.loadingOlder, state.oldestCursor]);

  const handleDelete = React.useCallback(async (messageId: string) => {
    setPendingDeletes((s) => new Set(s).add(messageId));
    try {
      const res = await fetch(`/api/chat/${messageId}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                deleted: true,
                deletedAt: new Date().toISOString(),
                body: viewer.role === "admin" ? m.body : null,
              }
            : m,
        ),
      );
    } catch {
      // Surface a soft toast in future iterations; for now leave the row.
    } finally {
      setPendingDeletes((s) => {
        const next = new Set(s);
        next.delete(messageId);
        return next;
      });
    }
  }, [viewer.role]);

  const handleSend = React.useCallback(
    async (body: string): Promise<SendOutcome> => {
      const trimmed = body.trim();
      if (trimmed.length === 0) return { ok: true };
      // Optimistic insert. Replaced by the polled-in real row when it arrives
      // (mergeMessages dedupes by id; we use a `pending-` id so it doesn't
      // collide).
      const tempId = `pending-${crypto.randomUUID()}`;
      const pendingMeta: ChatWebMeta = { bridge: "pending" };
      const optimistic: ChatMessage = {
        id: tempId,
        createdAt: new Date().toISOString(),
        source: "web",
        body: trimmed,
        deleted: false,
        deletedAt: null,
        authorDisplayName: viewer.displayName,
        authorUserId: viewer.userId,
        authorMcUsername: viewer.mcUsername,
        authorLink: { userId: viewer.userId, role: viewer.role, status: "approved" },
        meta: pendingMeta,
      };
      stuckToBottomRef.current = true;
      setMessages((prev) => [...prev, optimistic]);

      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ body: trimmed }),
        });
        if (res.status === 429) {
          const payload = (await res.json().catch(() => null)) as
            | { retryAfterMs?: number }
            | null;
          // Pull the optimistic row back out: the message never persisted.
          setMessages((prev) => prev.filter((m) => m.id !== tempId));
          return {
            ok: false,
            kind: "rate_limited",
            retryAfterMs: payload?.retryAfterMs ?? 4_000,
          };
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const inserted = (await res.json()) as {
          id: string;
          createdAt: string;
          meta: ChatWebMeta;
        };
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempId
              ? {
                  ...m,
                  id: inserted.id,
                  createdAt: inserted.createdAt,
                  meta: inserted.meta,
                }
              : m,
          ),
        );
        return { ok: true };
      } catch {
        const failedMeta: ChatWebMeta = {
          bridge: "failed",
          bridgeReason: "internal",
        };
        setMessages((prev) =>
          prev.map((m) => (m.id === tempId ? { ...m, meta: failedMeta } : m)),
        );
        return { ok: false, kind: "internal" };
      }
    },
    [viewer],
  );

  const clock = useChatClock();
  const grouped = React.useMemo(
    () => groupByDay(messages, clock),
    [messages, clock],
  );

  return (
    <div
      data-slot="chat-room"
      data-variant={variant}
      className={cn(
        "flex h-full min-h-0 flex-col overflow-hidden",
        variant === "card" ? "surface" : "bg-card",
      )}
    >
      <header
        className={cn(
          "flex shrink-0 items-center justify-between gap-3 px-4 py-3 sm:px-5",
          "border-b-2 border-border-strong bg-card",
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden
            className={cn(
              "grid size-8 shrink-0 place-items-center rounded-block",
              "border border-primary/45 bg-primary/15 text-primary",
              "shadow-(--shadow-block-sm)",
            )}
          >
            <MessageSquare className="size-4" />
          </span>
          <div className="min-w-0 leading-tight">
            <h2 className="truncate font-display text-sm font-semibold text-foreground">
              Global chat
            </h2>
            <p className="hidden truncate text-2xs text-text-faint sm:block">
              Everyone approved can read this room.
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <div
            className={cn(
              "inline-flex items-center gap-1.5 rounded-block border px-2 py-1",
              "font-pixel text-2xs font-semibold uppercase tracking-[0.16em] transition-colors",
              "shadow-(--shadow-block-sm)",
              state.online
                ? "border-success/45 bg-success/12 text-accent-foreground"
                : "border-destructive/45 bg-destructive/12 text-destructive",
            )}
            aria-live="polite"
            title={state.online ? "Live" : "Offline"}
          >
            {state.online ? (
              <Wifi className="size-3" aria-hidden />
            ) : (
              <WifiOff className="size-3" aria-hidden />
            )}
            <span className="sr-only sm:not-sr-only">
              {state.online ? "Live" : "Offline"}
            </span>
          </div>
          {headerActions}
        </div>
      </header>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="relative flex-1 overflow-y-auto"
      >
        <div className="flex min-h-full flex-col justify-end gap-1 px-3 py-4 sm:px-5">
          {state.oldestCursor ? (
            <div className="flex justify-center pb-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={state.loadingOlder}
                onClick={loadOlder}
                className="text-text-muted"
              >
                {state.loadingOlder ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Sparkles />
                )}
                Load older messages
              </Button>
            </div>
          ) : messages.length > 12 ? (
            <p className="pb-1 text-center text-2xs uppercase tracking-wider text-text-faint">
              You&apos;ve reached the start of the room.
            </p>
          ) : null}

          {bootstrapping ? (
            <SkeletonMessages />
          ) : messages.length === 0 ? (
            <EmptyState
              icon={<MessageSquare />}
              title="Nothing here yet"
              description="Be the first to drop a message: Minecraft chat appears here too."
            />
          ) : (
            <LayoutGroup id="chat-messages">
              {grouped.map((group) => (
                <DayGroup
                  key={group.dayKey}
                  group={group}
                  clock={clock}
                  viewer={viewer}
                  pendingDeletes={pendingDeletes}
                  onDelete={handleDelete}
                />
              ))}
            </LayoutGroup>
          )}
        </div>
      </div>

      <Composer
        warnAt={COMPOSER_WARN_AT}
        max={CHAT_BODY_MAX}
        onSend={handleSend}
      />
    </div>
  );
}

type DayGroupModel = {
  dayKey: string;
  dayLabel: string;
  messages: ChatMessage[];
};

function DayGroup({
  group,
  clock,
  viewer,
  pendingDeletes,
  onDelete,
}: {
  group: DayGroupModel;
  clock: ChatClock;
  viewer: Props["viewer"];
  pendingDeletes: Set<string>;
  onDelete: (id: string) => void;
}) {
  return (
    <section className="flex flex-col gap-1">
      <DayDivider label={group.dayLabel} />
      <AnimatePresence initial={false}>
        {group.messages.map((message, idx) => {
          const prev = idx > 0 ? group.messages[idx - 1] ?? null : null;
          const grouped = shouldGroupWithPrev(prev, message);
          return (
            <MessageRow
              key={message.id}
              message={message}
              grouped={grouped}
              clock={clock}
              viewer={viewer}
              pending={pendingDeletes.has(message.id)}
              onDelete={() => onDelete(message.id)}
            />
          );
        })}
      </AnimatePresence>
    </section>
  );
}

function DayDivider({ label }: { label: string }) {
  return (
    <div
      className="sticky top-0 z-10 -mx-3 mt-1 mb-1 flex items-center gap-2 px-3 py-1 sm:-mx-5 sm:px-5"
      role="separator"
      aria-label={label}
    >
      <span className="h-px flex-1 bg-border-strong/60" aria-hidden />
      <span className="rounded-block border border-border-strong bg-card px-2.5 py-0.5 font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-text-faint shadow-(--shadow-block-sm)">
        {label}
      </span>
      <span className="h-px flex-1 bg-border-strong/60" />
    </div>
  );
}

type MessageRowProps = {
  message: ChatMessage;
  grouped: boolean;
  clock: ChatClock;
  viewer: Props["viewer"];
  pending: boolean;
  onDelete: () => void;
};

const MessageRow = React.memo(function MessageRow({
  message,
  grouped,
  clock,
  viewer,
  pending,
  onDelete,
}: MessageRowProps) {
  const reduceMotion = useReducedMotion();
  const isSelf = message.authorUserId === viewer.userId;
  const isOptimistic = message.id.startsWith("pending-");
  // Bridge meta is only set on `web`-source rows; we render the badge only to
  // the author so other users don't see noisy per-message indicators.
  const webMeta =
    message.source === "web" ? readWebMeta(message.meta) : null;
  const showBridgeBadge = isSelf && webMeta !== null;

  return (
    <motion.article
      layout="position"
      initial={reduceMotion ? false : { opacity: 0, y: 6, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{
        duration: 0.22,
        ease: EASE_EMPHASIZED,
      }}
      className={cn(
        "group/message flex items-start gap-3 rounded-block px-2 py-1.5",
        "transition-colors duration-(--duration-fast)",
        "hover:bg-secondary/30",
        grouped ? "pt-0.5" : "pt-3",
        message.deleted && "opacity-70",
      )}
    >
      <div className="w-9 shrink-0">
        {grouped ? null : (
          <Avatar message={message} />
        )}
      </div>
      <div className="min-w-0 flex-1">
        {grouped ? null : (
          <header className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 leading-tight">
            <span
              className={cn(
                "font-display text-sm font-semibold",
                isSelf
                  ? "text-accent-foreground"
                  : "text-foreground",
              )}
            >
              {message.authorDisplayName}
            </span>
            <SourceBadge source={message.source} />
            {message.authorLink?.role === "admin" ? (
              <Badge tone="primary" size="sm">
                Admin
              </Badge>
            ) : null}
            <time
              dateTime={message.createdAt}
              className="font-display text-2xs tabular-nums text-text-faint"
              title={new Date(message.createdAt).toLocaleString(clock.locale, {
                timeZone: clock.timeZone,
              })}
            >
              {formatTime(message.createdAt, clock)}
            </time>
            {showBridgeBadge ? <BridgeBadge meta={webMeta!} /> : null}
            {isOptimistic && !showBridgeBadge ? (
              <span className="font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint">
                Sending…
              </span>
            ) : null}
          </header>
        )}
        <MessageBody message={message} />
      </div>
      {!message.deleted && viewer.role === "admin" && !isOptimistic ? (
        <button
          type="button"
          onClick={onDelete}
          disabled={pending}
          aria-label="Delete message"
          className={cn(
            "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-block",
            "text-text-faint opacity-0 transition",
            "hover:bg-destructive/12 hover:text-destructive",
            "focus-visible:opacity-100 group-hover/message:opacity-100",
            pending && "opacity-100",
          )}
        >
          {pending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Trash2 className="size-3.5" />
          )}
        </button>
      ) : null}
    </motion.article>
  );
});

function MessageBody({ message }: { message: ChatMessage }) {
  if (message.deleted && message.body === null) {
    return (
      <p className="text-sm italic leading-relaxed text-text-faint">
        message deleted
      </p>
    );
  }
  if (message.source === "system") {
    return (
      <p className="text-sm italic leading-relaxed text-text-secondary">
        {message.body}
      </p>
    );
  }
  return (
    <p
      className={cn(
        "whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/95",
        message.deleted && "italic text-text-muted line-through decoration-text-faint",
      )}
    >
      {message.body}
    </p>
  );
}

function SkeletonMessages() {
  // Pulsing rows that hint at the message layout. Three rows is enough: the
  // initial fetch usually settles in <200ms in dev, and on production the user
  // will see the same surface so even a brief flash needs to feel intentional.
  const widths = ["w-2/3", "w-4/5", "w-1/2"];
  return (
    <div className="flex flex-col gap-3 py-2" aria-hidden>
      {widths.map((w, i) => (
        <div key={i} className="flex items-start gap-3 px-2 py-1.5">
          <Skeleton className="size-8 shrink-0 rounded-block" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-3 w-24" />
            <Skeleton className={cn("h-3 bg-secondary/30", w)} />
          </div>
        </div>
      ))}
    </div>
  );
}

function Avatar({ message }: { message: ChatMessage }) {
  const mc =
    message.authorMcUsername ?? extractMcUsername(message.meta) ?? null;
  if (mc) {
    return (
      <PlayerFace
        src={skinSrc(mc)}
        className="pixelated size-8 rounded-block bg-secondary/60 ring-1 ring-border-strong"
        alt=""
      />
    );
  }
  return (
    <div
      className={cn(
        "grid size-8 place-items-center rounded-block text-[0.7rem] font-semibold",
        message.source === "system"
          ? "bg-secondary/40 text-text-muted"
          : "bg-primary/15 text-accent-foreground",
      )}
      aria-hidden
    >
      {message.source === "system"
        ? "·"
        : message.authorDisplayName.slice(0, 2).toUpperCase()}
    </div>
  );
}

// Small per-message pill telling the author whether their web message also
// landed in-game. Only the author sees this: other users don't need a
// running play-by-play of bridge transport state.
function BridgeBadge({ meta }: { meta: ChatWebMeta }) {
  if (meta.bridge === "ok") {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 text-2xs",
          "text-accent-foreground",
        )}
        title="Delivered to Minecraft chat"
      >
        <CheckCheck className="size-3" aria-hidden />
        <span className="font-pixel font-semibold uppercase tracking-[0.16em]">In-game</span>
      </span>
    );
  }
  if (meta.bridge === "pending") {
    return (
      <span
        className="inline-flex items-center gap-1 text-2xs text-text-faint"
        title="Bridging to Minecraft…"
      >
        <Loader2 className="size-3 animate-spin" aria-hidden />
        <span className="font-pixel font-semibold uppercase tracking-[0.16em]">Bridging…</span>
      </span>
    );
  }
  const reasonLabel =
    meta.bridgeReason === "unavailable"
      ? "Server unreachable"
      : meta.bridgeReason === "rate_limited"
        ? "Bridge throttled"
        : "Bridge failed";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-block px-1.5 py-0.5 text-2xs",
        "border border-warning/45 bg-warning/12 text-warning",
      )}
      title={`${reasonLabel}: message still saved to the web room.`}
    >
      <Zap className="size-3" aria-hidden />
      <span className="font-pixel font-semibold uppercase tracking-[0.16em]">Not in-game</span>
    </span>
  );
}

function SourceBadge({ source }: { source: ChatMessage["source"] }) {
  if (source === "web") {
    return (
      <Badge tone="outline" size="sm">
        Web
      </Badge>
    );
  }
  if (source === "mc") {
    return (
      <Badge tone="success" size="sm">
        MC
      </Badge>
    );
  }
  return (
    <Badge tone="muted" size="sm">
      System
    </Badge>
  );
}

function Composer({
  warnAt,
  max,
  onSend,
}: {
  warnAt: number;
  max: number;
  onSend: (body: string) => Promise<SendOutcome>;
}) {
  const [value, setValue] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [notice, setNotice] = React.useState<ComposerNotice | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);

  const remaining = max - value.trim().length;
  const tooLong = remaining < 0;
  const disabled = sending || tooLong || value.trim().length === 0;

  // Auto-dismiss the notice once the retry window is up: for a rate-limit
  // notice we hold the user back until the bucket opens, then clear so they
  // can try again without an explicit dismiss.
  React.useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), notice.holdMs);
    return () => window.clearTimeout(t);
  }, [notice]);

  const submit = React.useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      if (disabled) return;
      const body = value.trim();
      setSending(true);
      try {
        const outcome = await onSend(body);
        if (outcome.ok) {
          setValue("");
          setNotice(null);
        } else if (outcome.kind === "rate_limited") {
          setNotice({
            tone: "warning",
            label: "Slow down: too many messages",
            hint: `Try again in ${formatRetry(outcome.retryAfterMs)}.`,
            holdMs: Math.max(2_000, outcome.retryAfterMs + 250),
          });
        } else {
          setValue("");
          setNotice({
            tone: "danger",
            label: "Couldn't reach the server",
            hint: "Your message is saved to the web room: we'll bridge it when the server is back.",
            holdMs: 6_000,
          });
        }
      } finally {
        setSending(false);
        // Return focus so power-users can keep typing.
        textareaRef.current?.focus();
      }
    },
    [disabled, onSend, value],
  );

  // Auto-grow: cap at 6 lines so the composer doesn't eat the message list.
  React.useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [value]);

  return (
    <form
      onSubmit={submit}
      className="shrink-0 border-t-2 border-border-strong bg-card px-3 py-3 sm:px-4"
    >
      <AnimatePresence initial={false}>
        {notice ? (
          <motion.div
            key={notice.label}
            initial={{ opacity: 0, y: 4, height: 0 }}
            animate={{ opacity: 1, y: 0, height: "auto" }}
            exit={{ opacity: 0, y: -2, height: 0 }}
            transition={{
              duration: 0.18,
              ease: EASE_EMPHASIZED,
            }}
            className={cn(
              "mb-2 overflow-hidden rounded-block border px-3 py-1.5 text-2xs",
              "flex items-start gap-2",
              notice.tone === "warning"
                ? "border-warning/45 bg-warning/12 text-warning shadow-(--shadow-block-sm)"
                : "border-destructive/45 bg-destructive/12 text-destructive shadow-(--shadow-block-sm)",
            )}
            role="status"
            aria-live="polite"
          >
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="leading-snug">
              <span className="font-display font-semibold">
                {notice.label}.
              </span>{" "}
              <span className="text-text-secondary">{notice.hint}</span>
            </span>
          </motion.div>
        ) : null}
      </AnimatePresence>
      {/* Stacked layout: textarea spans the full panel width on its own row,
       * controls bar (key hint + counter + send) sits below. On a narrow
       * floating panel the earlier inline send-button kept squashing the
       * textarea so the placeholder wrapped over 3 lines. */}
      <div
        className={cn(
          "flex flex-col gap-2 rounded-block border-2 bg-muted/60 p-2",
          "shadow-[inset_0_2px_0_rgba(0,0,0,0.35),inset_0_-1px_0_rgba(255,255,255,0.06)]",
          "transition-colors duration-(--duration-fast)",
          "focus-within:border-ring focus-within:shadow-[inset_0_2px_0_rgba(0,0,0,0.35),inset_0_-1px_0_rgba(255,255,255,0.06),0_0_0_3px_color-mix(in_oklab,var(--color-ring)_22%,transparent)]",
          tooLong ? "border-destructive/60" : "border-border-strong",
        )}
      >
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void submit();
            }
          }}
          rows={2}
          maxLength={max + 200}
          placeholder="Type a message…"
          className={cn(
            "min-h-[2.75rem] max-h-40 w-full resize-none bg-transparent px-1 py-0.5 text-sm leading-relaxed",
            "text-foreground placeholder:text-text-faint focus:outline-none",
          )}
        />
        <div className="flex items-center justify-between gap-2">
          <span className="hidden font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint sm:inline">
            Enter to send · Shift+Enter for newline
          </span>
          <span className="font-pixel text-2xs uppercase tracking-[0.16em] text-text-faint sm:hidden">
            Enter to send
          </span>
          <div className="flex shrink-0 items-center gap-2">
            {value.length > warnAt ? (
              <span
                className={cn(
                  "font-display text-2xs tabular-nums",
                  tooLong ? "text-destructive" : "text-warning",
                )}
                aria-live="polite"
                title={tooLong ? "Message too long" : `${remaining} characters left`}
              >
                {remaining}
              </span>
            ) : null}
            <Button
              type="submit"
              size="sm"
              disabled={disabled}
              className="gap-1.5"
            >
              {sending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Send className="size-3.5" />
              )}
              Send
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}

type ComposerNotice = {
  tone: "warning" | "danger";
  label: string;
  hint: string;
  holdMs: number;
};

function formatRetry(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.ceil(seconds / 60);
  return `${mins}m`;
}

function mergeMessages(
  prev: ChatMessage[],
  incoming: ChatMessage[],
): ChatMessage[] {
  if (incoming.length === 0) return prev;
  const byId = new Map<string, ChatMessage>();
  for (const m of prev) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => {
    if (a.createdAt === b.createdAt) return a.id < b.id ? -1 : 1;
    return a.createdAt < b.createdAt ? -1 : 1;
  });
}

function shouldGroupWithPrev(prev: ChatMessage | null, msg: ChatMessage): boolean {
  if (!prev) return false;
  if (prev.source !== msg.source) return false;
  if (prev.authorDisplayName !== msg.authorDisplayName) return false;
  if (prev.authorUserId !== msg.authorUserId) return false;
  const dt = new Date(msg.createdAt).getTime() - new Date(prev.createdAt).getTime();
  return dt < 5 * 60_000; // group within 5 minutes
}

// Timestamps and day dividers belong in the viewer's own zone and locale,
// which the server can't know. Until hydration completes they format on a
// fixed UTC/en-US clock, so the server HTML and the hydrating client agree;
// the viewer's clock takes over on the very next render.
type ChatClock = { locale: string | undefined; timeZone: string | undefined };

const HYDRATION_CLOCK: ChatClock = { locale: "en-US", timeZone: "UTC" };
const VIEWER_CLOCK: ChatClock = { locale: undefined, timeZone: undefined };

function useChatClock(): ChatClock {
  return useHydrated() ? VIEWER_CLOCK : HYDRATION_CLOCK;
}

// Calendar-day ordinal of `d` on `clock`, so grouping and the
// "Today"/"Yesterday" math use the same zone the labels print in.
function dayNumber(d: Date, clock: ChatClock): number {
  const utc = clock.timeZone === "UTC";
  return (
    Date.UTC(
      utc ? d.getUTCFullYear() : d.getFullYear(),
      utc ? d.getUTCMonth() : d.getMonth(),
      utc ? d.getUTCDate() : d.getDate(),
    ) / 86_400_000
  );
}

function groupByDay(messages: ChatMessage[], clock: ChatClock): DayGroupModel[] {
  const groups: DayGroupModel[] = [];
  for (const m of messages) {
    const d = new Date(m.createdAt);
    const dayKey = String(dayNumber(d, clock));
    const last = groups[groups.length - 1];
    if (last && last.dayKey === dayKey) {
      last.messages.push(m);
      continue;
    }
    groups.push({ dayKey, dayLabel: formatDayLabel(d, clock), messages: [m] });
  }
  return groups;
}

function formatDayLabel(d: Date, clock: ChatClock): string {
  const today = new Date();
  const diff = dayNumber(today, clock) - dayNumber(d, clock);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff < 7) {
    return d.toLocaleDateString(clock.locale, {
      weekday: "long",
      timeZone: clock.timeZone,
    });
  }
  const year = (x: Date) =>
    clock.timeZone === "UTC" ? x.getUTCFullYear() : x.getFullYear();
  return d.toLocaleDateString(clock.locale, {
    month: "short",
    day: "numeric",
    year: year(d) === year(today) ? undefined : "numeric",
    timeZone: clock.timeZone,
  });
}

function formatTime(iso: string, clock: ChatClock): string {
  return new Date(iso).toLocaleTimeString(clock.locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: clock.timeZone,
  });
}

function extractMcUsername(meta: unknown): string | null {
  if (!meta || typeof meta !== "object") return null;
  const value = (meta as { mcUsername?: unknown }).mcUsername;
  return typeof value === "string" ? value : null;
}
