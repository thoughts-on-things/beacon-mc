import * as React from "react";
import type {
  JoinInstructionField,
  JoinInstructionsModel,
  LauncherInstruction,
} from "@/lib/join-access-policy";
import { cn } from "@thoughts-on-things/beacon-ui";
import { CopyButton } from "@thoughts-on-things/beacon-ui";

interface JoinInstructionsProps {
  model: JoinInstructionsModel;
  className?: string;
}

export function JoinInstructions({ model, className }: JoinInstructionsProps) {
  return (
    <div className={cn("flex flex-col gap-4", className)}>
      <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-block border border-border-strong bg-border-strong sm:grid-cols-2">
        {model.fields.map((field) => (
          <Field key={field.label} {...field} />
        ))}
      </dl>
      {model.launcherInstructions.length > 0 ? (
        <LauncherInstructions items={model.launcherInstructions} />
      ) : null}
    </div>
  );
}

function Field({
  label,
  value,
  locked,
  copyable = false,
  mono = false,
  dim = false,
}: JoinInstructionField) {
  return (
    <div
      className={cn("flex min-w-0 flex-col gap-2 bg-card px-4 py-3")}
    >
      <dt className="font-pixel text-2xs font-semibold uppercase tracking-[0.18em] text-text-faint">
        {label}
      </dt>
      <dd className="flex min-w-0 items-center justify-between gap-2.5">
        <span
          className={cn(
            "min-w-0 truncate text-sm",
            mono && "font-mono",
            locked || dim ? "text-text-faint" : "text-foreground",
          )}
          title={value}
        >
          {value}
        </span>
        {copyable ? (
          <CopyButton value={value} iconOnly aria-label={`Copy ${label}`} />
        ) : null}
      </dd>
    </div>
  );
}

function LauncherInstructions({ items }: { items: LauncherInstruction[] }) {
  return (
    <div
      className="grid grid-cols-1 gap-px overflow-hidden rounded-block border border-border-strong bg-border-strong sm:grid-cols-3"
      aria-label="Launcher instructions"
    >
      {items.map((item) => (
        <div key={item.title} className="min-w-0 bg-card px-4 py-3">
          <span className="font-pixel text-xs font-semibold uppercase tracking-[0.16em] text-text-secondary">
            {item.title}
          </span>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            {item.body}
          </p>
        </div>
      ))}
    </div>
  );
}
