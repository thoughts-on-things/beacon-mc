// Gathers the release content that beacon-mc.io serves into this package:
// the operator docs (site/docs), the changelog and the CLI installer scripts.
// Runs before `pnpm pack`, so the published tarball carries exactly what the
// release tag holds. The copies are build output and stay out of git.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = dirname(fileURLToPath(import.meta.url));
const repo = join(pkg, "..", "..");

for (const out of ["docs", "installers", "CHANGELOG.md"]) {
  rmSync(join(pkg, out), { recursive: true, force: true });
}

cpSync(join(repo, "site", "docs"), join(pkg, "docs"), { recursive: true });
cpSync(join(repo, "CHANGELOG.md"), join(pkg, "CHANGELOG.md"));

mkdirSync(join(pkg, "installers"));
for (const script of ["install.sh", "install.ps1", "bootstrap.sh"]) {
  cpSync(join(repo, "packages", "cli", script), join(pkg, "installers", script));
}
