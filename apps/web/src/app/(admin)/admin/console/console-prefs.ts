// Tiny localStorage-backed preference store for the console. Per-browser, best
// effort: every accessor guards SSR, a disabled/quota'd store, and bad JSON, so
// a failure just falls back to the default rather than throwing.

import {
  CONSOLE_SKIN_IDS,
  DEFAULT_SKIN,
  type ConsoleSkin,
} from "./console-skins";

const PREFIX = "beacon.console.";

function read<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    return raw == null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    /* storage disabled or full — preferences are best-effort */
  }
}

const HISTORY_MAX = 200;

export function loadHistory(): string[] {
  const list = read<unknown>("history", []);
  if (!Array.isArray(list)) return [];
  return list.filter((x): x is string => typeof x === "string").slice(-HISTORY_MAX);
}

export function saveHistory(list: string[]): void {
  write("history", list.slice(-HISTORY_MAX));
}

export function loadExpanded(): boolean {
  return read<boolean>("expanded", false) === true;
}

export function saveExpanded(value: boolean): void {
  write("expanded", value);
}

const MACROS_MAX = 24;

export function loadMacros(): string[] {
  const list = read<unknown>("macros", []);
  if (!Array.isArray(list)) return [];
  return list.filter((x): x is string => typeof x === "string").slice(0, MACROS_MAX);
}

export function saveMacros(list: string[]): void {
  write("macros", list.slice(0, MACROS_MAX));
}

export function loadSkin(): ConsoleSkin {
  const value = read<string>("skin", DEFAULT_SKIN);
  return (CONSOLE_SKIN_IDS as readonly string[]).includes(value)
    ? (value as ConsoleSkin)
    : DEFAULT_SKIN;
}

export function saveSkin(skin: ConsoleSkin): void {
  write("skin", skin);
}
