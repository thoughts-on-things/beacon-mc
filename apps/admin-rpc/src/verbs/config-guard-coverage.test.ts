// Every verb that writes a loadout must be locked when beacon.yaml manages
// loadouts, or a dashboard edit is silently reverted by the next apply. The
// guard list in @beacon/shared/config is hand-maintained, so this scans the
// verb sources for handlers that save a loadout or move the active pointer,
// directly or through a helper in the same file. Operation handlers are
// reached through verbs that are already guarded; `snapshot.restore` stays
// open on purpose (recovery), and the docs say a restore shows up as drift.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { configSectionForCall } from "@beacon/shared/config";

const WRITERS = ["saveLoadout", "setActiveLoadoutId", "deleteLoadout"];

type Block = { name: string; verb: string | null; body: string };

// Split a module into top-level declarations: functions and `defineVerb`s.
function blocks(source: string): Block[] {
  const start = /^(?:export )?(?:const (\w+) = defineVerb\(\s*"([^"]+)"|(?:async )?function (\w+))/gm;
  const marks = [...source.matchAll(start)];
  return marks.map((m, i) => ({
    name: m[1] ?? m[3]!,
    verb: m[2] ?? null,
    body: source.slice(m.index, marks[i + 1]?.index ?? source.length),
  }));
}

function loadoutWritingVerbs(source: string): string[] {
  const all = blocks(source);
  const writers = new Set(WRITERS);
  // Helpers that call a writer are writers too; iterate to a fixpoint.
  for (let grew = true; grew; ) {
    grew = false;
    for (const b of all) {
      if (b.verb || writers.has(b.name)) continue;
      if ([...writers].some((w) => new RegExp(`\\b${w}\\(`).test(b.body))) {
        writers.add(b.name);
        grew = true;
      }
    }
  }
  return all
    .filter((b) => b.verb && [...writers].some((w) => new RegExp(`\\b${w}\\(`).test(b.body)))
    .map((b) => b.verb!);
}

test("every verb that writes a loadout is locked with the loadouts section", () => {
  const dir = new URL("./", import.meta.url);
  const found = readdirSync(dir)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .flatMap((f) => loadoutWritingVerbs(readFileSync(new URL(f, dir), "utf8")));

  assert.ok(found.includes("loadouts.save"), "scanner found no loadout writers; is it still reading verbs/?");
  const unguarded = found.filter(
    (verb) => configSectionForCall(verb, { envOverrides: { X: "1" } }) !== "loadouts",
  );
  assert.deepEqual(
    unguarded,
    [],
    "Add these verbs to the loadouts guards in packages/shared/src/config/sections.ts",
  );
});
