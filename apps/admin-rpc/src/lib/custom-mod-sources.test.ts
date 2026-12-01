import assert from "node:assert/strict";
import { test } from "node:test";

import type { CustomModSpecOf } from "@beacon/shared/custom-mods";

import type { FetchLike } from "./custom-mod-fetch.js";
import {
  releaseDriver,
  resolveLatestArtifact,
  sourceDriver,
  type NormalizedRelease,
} from "./custom-mod-sources.js";

const spec = (over: Partial<CustomModSpecOf<"github-release">> = {}) =>
  ({
    kind: "github-release",
    repo: "me/my-mod",
    assetPattern: "*.jar",
    includePrereleases: false,
    ...over,
  }) as CustomModSpecOf<"github-release">;

function release(over: Partial<NormalizedRelease>): NormalizedRelease {
  return {
    tag: "v1",
    draft: false,
    prerelease: false,
    publishedAt: "2026-11-01T00:00:00Z",
    body: null,
    assets: [{ name: "my-mod-1.jar", downloadUrl: "https://host.test/1" }],
    ...over,
  };
}

test("the shared release walker skips drafts, pre-releases and asset-less releases", async () => {
  // Any release-hosting kind gets this behaviour by supplying listReleases.
  const driver = releaseDriver<CustomModSpecOf<"github-release">>({
    downloadAccept: "application/octet-stream",
    listReleases: async () => [
      release({ tag: "v4", draft: true }),
      release({ tag: "v3", prerelease: true }),
      release({ tag: "v2", assets: [{ name: "notes.md", downloadUrl: "x" }] }),
      release({ tag: "v1" }),
    ],
  });
  const artifact = await driver.resolveLatest(spec(), null);
  assert.equal(artifact.label, "v1");
  assert.equal(artifact.downloadUrl, "https://host.test/1");
  assert.equal(artifact.accept, "application/octet-stream");

  const withPre = await driver.resolveLatest(spec({ includePrereleases: true }), null);
  assert.equal(withPre.label, "v3");
  assert.equal(withPre.prerelease, true);
});

test("GitHub releases resolve to the asset API URL with the token", async () => {
  const seen: { url: string; auth?: string }[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    seen.push({ url, auth: (init.headers as Record<string, string>).authorization });
    return Response.json([
      {
        tag_name: "v2.0.0",
        body: "notes",
        draft: false,
        prerelease: false,
        published_at: "2026-11-20T00:00:00Z",
        assets: [
          { name: "my-mod-2.0.0.jar", url: "https://api.github.com/repos/me/my-mod/releases/assets/9" },
          { name: "my-mod-2.0.0-sources.jar", url: "https://api.github.com/x" },
        ],
      },
    ]);
  };
  const artifact = await resolveLatestArtifact(
    spec(),
    { host: "api.github.com", token: "t" },
    fetchImpl,
  );
  assert.equal(seen[0]!.url, "https://api.github.com/repos/me/my-mod/releases?per_page=30");
  assert.equal(seen[0]!.auth, "Bearer t");
  assert.equal(artifact.downloadUrl, "https://api.github.com/repos/me/my-mod/releases/assets/9");
  assert.equal(artifact.filename, "my-mod-2.0.0.jar");
  assert.equal(artifact.changelog, "notes");
  assert.equal(sourceDriver(spec()).downloadAccept, "application/octet-stream");
});

test("a URL source resolves to itself", async () => {
  const artifact = await resolveLatestArtifact(
    { kind: "url", url: "https://example.com/a.jar" },
    null,
  );
  assert.equal(artifact.downloadUrl, "https://example.com/a.jar");
  assert.equal(sourceDriver({ kind: "url", url: "https://example.com/a.jar" }).downloadAccept, undefined);
});
