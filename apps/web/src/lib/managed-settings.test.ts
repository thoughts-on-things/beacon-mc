import assert from "node:assert/strict";
import { test } from "node:test";
import type { ComponentProps } from "react";
import { jsx } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

import { ManagedSettings } from "../components/managed-settings";

function render(source: string | null | undefined, layout: "group" | "card") {
  return renderToStaticMarkup(jsx(ManagedSettings, {
    managed: source === undefined ? null : { source },
    subject: "map settings",
    layout,
    children: "Map values",
  } satisfies ComponentProps<typeof ManagedSettings>));
}

test("the labelled managed section encloses its values and source actions", () => {
  for (const layout of ["group", "card"] as const) {
    const html = render("https://example.com/config", layout);
    assert.match(html, /^<section aria-label="Read-only settings for map settings"/);
    assert.match(html, /<header[^>]*>.*Read-only.*View source.*Config as code.*<\/header>.*Map values.*<\/section>$/);
    assert.match(html, /href="https:\/\/example.com\/config"/);
    assert.match(html, /href="\/admin\/config"/);
  }
});

test("a missing or local source keeps the frame without a source link", () => {
  for (const source of [null, "deploy/beacon.yaml"]) {
    const html = render(source, "card");
    assert.match(html, /Read-only/);
    assert.match(html, /Map values/);
    assert.doesNotMatch(html, /View source/);
    if (source) assert.ok(html.includes(source));
  }
});

test("unmanaged groups and cards keep their regular layout", () => {
  assert.equal(render(undefined, "group"), "Map values");
  const card = render(undefined, "card");
  assert.match(card, /data-slot="card"/);
  assert.match(card, /Map values/);
  assert.doesNotMatch(card, /Read-only|beacon\.yaml|Config as code/);
});
