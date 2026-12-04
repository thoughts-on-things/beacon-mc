import type { ReactNode } from "react";
import { CircleCheck, TriangleAlert } from "lucide-react";

import { cn } from "@thoughts-on-things/beacon-ui";

/** Inline error / success banner for forms with their own submit handling. */
export function FormAlert({
  tone,
  children,
}: {
  tone: "error" | "success";
  children: ReactNode;
}) {
  const isError = tone === "error";
  const Icon = isError ? TriangleAlert : CircleCheck;
  return (
    <p
      role={isError ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2 rounded-block border px-3 py-2.5 text-sm",
        isError
          ? "border-destructive/45 bg-destructive/10 text-destructive"
          : "border-primary/45 bg-primary/10 text-primary",
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
