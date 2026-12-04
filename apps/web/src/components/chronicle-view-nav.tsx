import Link from "next/link";
import { BookOpenText, Radio } from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";

export function ChronicleViewNav({ active }: { active: "week" | "live" }) {
  const views = [
    {
      id: "week" as const,
      href: "/chronicle",
      label: "This week",
      description: "The story so far",
      icon: BookOpenText,
    },
    {
      id: "live" as const,
      href: "/today",
      label: "Live today",
      description: "What is happening now",
      icon: Radio,
    },
  ];

  return (
    <nav
      aria-label="Chronicle views"
      className="grid max-w-2xl grid-cols-2 gap-px overflow-hidden rounded-lg border border-border-strong bg-border-strong shadow-(--shadow-block-sm)"
    >
      {views.map((view) => {
        const Icon = view.icon;
        const selected = view.id === active;
        return (
          <Link
            key={view.id}
            href={view.href}
            aria-current={selected ? "page" : undefined}
            className={cn(
              "group flex min-w-0 items-center gap-2.5 bg-card px-3 py-3 transition-colors duration-(--duration-fast) sm:gap-3 sm:px-3.5",
              selected ? "bg-surface" : "hover:bg-surface/70",
            )}
          >
            <span
              className={cn(
                "grid size-9 shrink-0 place-items-center rounded-block border shadow-(--shadow-bevel)",
                selected
                  ? "border-primary/35 bg-primary/10 text-primary"
                  : "border-border-strong bg-muted text-text-faint group-hover:text-text-muted",
              )}
            >
              <Icon className="size-4" aria-hidden />
            </span>
            <span className="min-w-0">
              <span className="block font-display text-sm font-bold text-foreground">
                {view.label}
              </span>
              <span className="hidden truncate text-xs text-text-faint sm:block">
                {view.description}
              </span>
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
