"use client";

import * as React from "react";

// Copy-to-clipboard with a transient "copied" indicator. Handles the
// fiddly bits one-off implementations miss: timer reset on re-click,
// cleanup on unmount, and clipboard availability (insecure origins).
export function useCopy(ttlMs = 1500): {
  copied: boolean;
  copy: (text: string) => void;
} {
  const [copied, setCopied] = React.useState(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = React.useCallback(
    (text: string) => {
      if (!navigator.clipboard) return;
      void navigator.clipboard.writeText(text).then(() => {
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), ttlMs);
      });
    },
    [ttlMs],
  );

  return { copied, copy };
}
