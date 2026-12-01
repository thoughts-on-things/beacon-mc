"use client";

import * as React from "react";

function subscribeNoop() {
  return () => {};
}

/**
 * False during SSR and the hydrating render, true on every render after.
 * Gate anything the server can't reproduce — the viewer's time zone and
 * locale above all — on this, so the hydrating pass matches the server HTML
 * and the client-only value lands on the very next render.
 */
export function useHydrated(): boolean {
  return React.useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );
}
