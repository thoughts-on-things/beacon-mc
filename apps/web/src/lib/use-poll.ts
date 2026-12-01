"use client";

import * as React from "react";

type PollCallback = () => number | void | Promise<number | void>;

/**
 * Visibility-aware polling. Runs `callback` every `delayMs` while the tab is
 * foregrounded, pauses when it goes to the background (Page Visibility API),
 * and on return fires once immediately so a refocused view is instantly fresh.
 * A backgrounded dashboard therefore stops hitting the network entirely —
 * which matters here because several surfaces poll on tight cadences (the live
 * map roster every couple of seconds, chat every few).
 *
 * `callback` may return a number to override the delay before the *next* run
 * (adaptive pollers — e.g. poll faster while the server is down); returning
 * nothing keeps `delayMs`. The latest `callback`/`delayMs` are read through a
 * ref each cycle, so passing a fresh closure or a state-derived delay needs no
 * re-subscribe (only `enabled`/`immediate` reset the timer).
 */
export function usePoll(
  callback: PollCallback,
  delayMs: number,
  options: { enabled?: boolean; immediate?: boolean } = {},
): void {
  const { enabled = true, immediate = false } = options;
  const callbackRef = React.useRef(callback);
  const delayRef = React.useRef(delayMs);

  // Keep the latest closure/delay in refs (the loop reads them each cycle)
  // without resetting the timer on every render.
  React.useEffect(() => {
    callbackRef.current = callback;
    delayRef.current = delayMs;
  });

  React.useEffect(() => {
    if (!enabled) return;
    let timer: number | null = null;
    let inflight = false;
    let stopped = false;

    const clear = () => {
      if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const run = async () => {
      timer = null;
      if (inflight) return;
      inflight = true;
      let next: number | void;
      try {
        next = await callbackRef.current();
      } catch {
        next = undefined;
      } finally {
        inflight = false;
      }
      // Re-arm only while still mounted and foregrounded; visibility flips
      // restart the loop via the listener below.
      if (stopped || document.hidden) return;
      timer = window.setTimeout(
        run,
        typeof next === "number" ? next : delayRef.current,
      );
    };

    const onVisibility = () => {
      if (document.hidden) clear();
      else if (timer == null && !inflight) void run();
    };

    if (!document.hidden) {
      if (immediate) void run();
      else timer = window.setTimeout(run, delayRef.current);
    }
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      stopped = true;
      clear();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, immediate]);
}
