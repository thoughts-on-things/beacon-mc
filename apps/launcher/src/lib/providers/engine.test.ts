import assert from "node:assert/strict";
import test from "node:test";

import type {
  ModProvider,
  ProviderProjectSummary,
  ProviderVersion,
} from "@beacon/shared/mod-provider";

import { makeAddonProvider } from "./engine";

const project = (projectId: string, title: string): ProviderProjectSummary => ({
  provider: "modrinth",
  projectId,
  slug: projectId,
  title,
  description: "",
  bodyMarkdown: null,
  projectType: "mod",
  loaders: ["fabric"],
  gameVersions: ["26.2"],
  categories: [],
  iconUrl: null,
  featuredImage: null,
  gallery: [],
  author: null,
  license: null,
  serverSide: "optional",
  clientSide: "required",
  downloads: 0,
  followers: 0,
  latestVersionId: null,
  updatedAt: "2026-08-01T00:00:00Z",
});

const version = (
  projectId: string,
  versionId: string,
  dependencies: ProviderVersion["dependencies"] = [],
): ProviderVersion => ({
  provider: "modrinth",
  projectId,
  versionId,
  name: versionId,
  versionNumber: versionId,
  versionType: "release",
  loaders: ["fabric"],
  gameVersions: ["26.2"],
  changelog: null,
  files: [{
    hashSha1: "a".repeat(40),
    hashSha512: "b".repeat(128),
    url: `https://cdn.modrinth.com/data/${projectId}/${versionId}.jar`,
    filename: `${projectId}.jar`,
    primary: true,
    sizeBytes: 100,
  }],
  dependencies,
  publishedAt: "2026-08-01T00:00:00Z",
  downloads: 0,
});

test("exact replacement versions resolve transitive required libraries", async () => {
  const root = version("root", "root-26.2", [
    { projectId: "library", versionId: null, dependencyType: "required" },
  ]);
  const library = version("library", "library-26.2");
  const projects = new Map([
    ["root", project("root", "Root mod")],
    ["library", project("library", "Library")],
  ]);
  const versions = new Map([[root.versionId, root], [library.versionId, library]]);
  const client: ModProvider = {
    id: "modrinth",
    async searchProjects() { return { hits: [], total: 0, limit: 0, offset: 0 }; },
    async getProject(id) { return projects.get(id)!; },
    async listVersions(id) { return id === "library" ? [library] : [root]; },
    async getVersion(id) { return versions.get(id)!; },
    async resolveProjects() { return new Map(); },
    invalidate() {},
  };
  const provider = makeAddonProvider({
    id: "modrinth",
    label: "Modrinth",
    client: () => client,
    fileUsable: (file) => Boolean(file.hashSha1 && file.hashSha512),
  });

  const dependencies = await provider.resolveVersionDependencies({
    mod: {
      provider: "modrinth",
      projectId: "root",
      slug: "root",
      title: "Root mod",
      iconUrl: null,
      versionId: "root-old",
      versionNumber: "old",
      fileName: "root.jar",
      downloadUrl: "https://cdn.modrinth.com/data/root/root.jar",
      sha1: "a".repeat(40),
      sha512: "b".repeat(128),
      fileSizeBytes: 100,
      required: true,
      reason: "",
    },
    versionId: root.versionId,
    loader: "fabric",
    mcVersion: "26.2",
  });

  assert.deepEqual(dependencies.map((entry) => entry.projectId), ["library"]);
  assert.equal(dependencies[0]?.reason, "Required by Root mod");
});
