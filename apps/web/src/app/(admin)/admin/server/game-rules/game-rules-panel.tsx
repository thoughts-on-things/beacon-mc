"use client";

import * as React from "react";
import { Loader2, RotateCcw, Search } from "lucide-react";

import {
  GAME_RULE_CATEGORIES,
  getGameRule,
  normalizeGameRuleValue,
  type GameRule,
} from "@beacon/shared/game-rules";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Input,
  Switch,
} from "@thoughts-on-things/beacon-ui";

import { setGameRule } from "@/lib/actions/game-rules";

type Entry = { rule: GameRule; value: string };

export function GameRulesPanel({ rules }: { rules: { id: string; value: string }[] }) {
  const [values, setValues] = React.useState(() =>
    Object.fromEntries(rules.map((r) => [r.id, r.value])),
  );
  const [query, setQuery] = React.useState("");
  const [changedOnly, setChangedOnly] = React.useState(false);

  const entries = rules.flatMap(({ id }): Entry[] => {
    const rule = getGameRule(id);
    return rule ? [{ rule, value: values[id]! }] : [];
  });
  const changedCount = entries.filter(isChanged).length;
  const shown = entries.filter(
    (e) => matches(e.rule, query) && (!changedOnly || isChanged(e)),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-faint"
            aria-hidden
          />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search game rules"
            aria-label="Search game rules"
            className="pl-9"
          />
        </div>
        <label className="flex shrink-0 items-center justify-between gap-3 text-sm text-text-secondary">
          Changed from default ({changedCount})
          <Switch checked={changedOnly} onCheckedChange={setChangedOnly} />
        </label>
      </div>

      {shown.length === 0 ? (
        <EmptyState
          icon={<Search />}
          title={query ? "No matching game rules" : "Everything is at its default"}
          description={query ? "Try a different word, or the rule's own name." : undefined}
        />
      ) : null}

      {GAME_RULE_CATEGORIES.map((category) => {
        const inCategory = shown.filter((e) => e.rule.category === category.id);
        if (inCategory.length === 0) return null;
        return (
          <Card key={category.id}>
            <CardHeader>
              <CardTitle>{category.title}</CardTitle>
              <CardDescription>{category.description}</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y divide-border/60">
                {inCategory.map(({ rule, value }) => (
                  <RuleRow
                    key={rule.id}
                    rule={rule}
                    value={value}
                    onSaved={(next) => setValues((v) => ({ ...v, [rule.id]: next }))}
                  />
                ))}
              </ul>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

function isChanged({ rule, value }: Entry): boolean {
  return value !== String(rule.defaultValue);
}

function matches(rule: GameRule, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [rule.label, rule.description, rule.id, rule.legacyName ?? ""].some((text) =>
    text.toLowerCase().includes(q),
  );
}

function RuleRow({
  rule,
  value,
  onSaved,
}: {
  rule: GameRule;
  value: string;
  onSaved: (value: string) => void;
}) {
  const [pending, startTransition] = React.useTransition();
  const [optimistic, setOptimistic] = React.useOptimistic(value);
  // Text being typed in a number rule; null shows the saved value.
  const [draft, setDraft] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const isToggle = typeof rule.defaultValue === "boolean";
  const changed = isChanged({ rule, value: optimistic });
  const labelId = `rule-${rule.id}`;

  function save(raw: string) {
    const next = normalizeGameRuleValue(rule, raw);
    if (next === null) {
      setError(
        rule.max === 2_147_483_647
          ? `Enter a whole number, ${rule.min} or more.`
          : `Enter a whole number from ${rule.min} to ${rule.max}.`,
      );
      return;
    }
    setError(null);
    setDraft(null);
    if (next === value) return;
    startTransition(async () => {
      setOptimistic(next);
      const res = await setGameRule(rule.id, next);
      if (res.ok) onSaved(res.value);
      else setError(res.error);
    });
  }

  return (
    <li className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span id={labelId} className="text-sm font-medium text-foreground">
            {rule.label}
          </span>
          {changed ? (
            <Badge tone="primary" size="sm">
              Changed
            </Badge>
          ) : null}
        </div>
        <p className="mt-0.5 text-sm text-text-secondary">{rule.description}</p>
        <p className="mt-1 text-xs text-text-faint">
          <code className="font-mono wrap-anywhere">{rule.id}</code> · Default{" "}
          {isToggle ? (rule.defaultValue ? "on" : "off") : rule.defaultValue}
        </p>
        {error ? (
          <p role="alert" className="mt-1 text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {pending ? (
          <Loader2
            className="size-4 animate-(--animate-block-spin) text-text-faint"
            aria-label="Saving"
          />
        ) : changed ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => save(String(rule.defaultValue))}
            aria-label={`Reset ${rule.label} to default`}
            title="Reset to default"
          >
            <RotateCcw className="size-4" aria-hidden />
          </Button>
        ) : null}
        {isToggle ? (
          <Switch
            checked={optimistic === "true"}
            onCheckedChange={(on) => save(String(on))}
            disabled={pending}
            aria-labelledby={labelId}
          />
        ) : (
          <Input
            inputMode="numeric"
            value={draft ?? optimistic}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => draft !== null && save(draft)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                setDraft(null);
                setError(null);
              }
            }}
            disabled={pending}
            aria-labelledby={labelId}
            aria-invalid={error ? true : undefined}
            className="w-24 text-right font-mono"
          />
        )}
      </div>
    </li>
  );
}
