"use client";

import * as React from "react";
import { AlertTriangle } from "lucide-react";

import { Input, cn } from "@thoughts-on-things/beacon-ui";

import { fetchLoaderVersions, type LoaderVersions } from "@/lib/actions/loader-versions";

// A Minecraft version field that knows what's out. It suggests releases as you
// type, offers the newest one the loader has a stable build for, and warns
// about a newer one the loader isn't ready for. Without the metadata it is a
// plain text field.
export function MinecraftVersionInput({
  loaderId,
  value,
  onValueChange,
  className,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "value" | "onChange" | "list"> & {
  /** Loader to look versions up for; the live server's when omitted. */
  loaderId?: string;
  value: string;
  onValueChange: (value: string) => void;
}) {
  const listId = React.useId();
  const versions = useLoaderVersions(loaderId, !props.disabled);
  const typed = value.trim();
  const problem = versions?.newer.find((n) => n.version === typed)?.note;
  const recommended = versions?.recommended;

  return (
    <div className="space-y-2">
      <Input
        {...props}
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        list={versions?.releases.length ? listId : undefined}
        autoComplete="off"
        spellCheck={false}
        className={cn("font-mono", className)}
      />
      {versions?.releases.length ? (
        <datalist id={listId}>
          {versions.releases.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
      ) : null}
      {recommended && typed !== recommended ? (
        <button
          type="button"
          onClick={() => onValueChange(recommended)}
          className="block text-left text-xs text-primary underline-offset-2 hover:underline focus-visible:underline"
        >
          Use {recommended}, the newest stable for {versions.loaderLabel}
        </button>
      ) : null}
      {problem ? (
        <p role="status" className="flex items-start gap-1.5 text-xs leading-snug text-warning">
          <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden />
          {problem}
        </p>
      ) : null}
    </div>
  );
}

function useLoaderVersions(loaderId: string | undefined, enabled: boolean) {
  const key = loaderId ?? "";
  const [state, setState] = React.useState<{ key: string; versions: LoaderVersions | null }>();
  React.useEffect(() => {
    if (!enabled) return;
    let active = true;
    void fetchLoaderVersions(key || undefined).then((versions) => {
      if (active) setState({ key, versions });
    });
    return () => {
      active = false;
    };
  }, [key, enabled]);
  // Never show one loader's advice against another while the new one loads.
  return enabled && state?.key === key ? state.versions : null;
}
