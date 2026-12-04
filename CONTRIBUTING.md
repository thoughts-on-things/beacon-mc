# Contributing to Beacon

Thanks for helping. Bug reports, fixes, docs and features are all welcome.
Beacon is alpha and moves quickly, so for anything larger than a small fix,
open an issue or discussion first so we can agree on the shape before you
build it.

## Set up

You need **Node.js 26**, **pnpm** (the version is pinned in `package.json`;
`corepack enable` picks it up), **Docker** and [`just`](https://just.systems).
The launcher also needs a [Rust toolchain](https://rustup.rs) for its native
shell.

```sh
pnpm install      # also installs the git hooks (lefthook)
just dev          # Minecraft + admin-rpc + web on http://localhost:3000
```

`just dev` builds the stack from your checkout, runs the real migrations and
seeds five debug personas with realistic activity. Sign in by picking a
persona from the debug menu in the corner. `just down` stops everything and
wipes `.beacon-dev/`; `just` on its own lists every recipe.

| Area | Loop |
| --- | --- |
| Dashboard (`apps/web`) and `admin-rpc` | `just dev`, then re-run it after changes (only changed images rebuild) |
| CLI (`packages/cli`) | `just beacon --help` builds and runs it |
| Launcher UI (`apps/launcher`) | `just launcher-web` (browser, no Rust) or `just launcher` (native) |
| Operator docs (`site/docs`) | Plain MDX; they render on [beacon-mc.io/docs](https://beacon-mc.io/docs) |

Minecraft login is brokered by Beacon Atlas, which is not part of this
repository, so local development uses the seeded personas. See
[docs/AUTH_BROKER.md](docs/AUTH_BROKER.md) for how the real flow works.

## Before you open a pull request

```sh
pnpm typecheck
pnpm lint
pnpm test
```

The pre-commit hook runs typecheck and lint, and pre-push runs the tests.
For UI changes, also check the affected pages in a real browser at phone
(375px) and desktop widths: type checks don't catch visual regressions.

[AGENTS.md](AGENTS.md) is the detailed handbook. Read the relevant section
before you change these areas:

- **Privileged operations.** `web` must never get the Docker socket or RCON
  write access. New privileged work becomes a verb on `admin-rpc`.
- **The design system.** Tokens only, no hardcoded colors, and reuse the
  primitives in `packages/ui` before adding new ones.
- **Published packages.** `beacon-protocol`, `minecraft`, `ui` and `site` are
  published to npm as `@thoughts-on-things/beacon-*` with every release, and
  Beacon Atlas builds against them. Keep their changes backward compatible,
  and keep them free of the private `@beacon/*` packages.

## Pull requests

- Keep each PR to one change, with tests where behavior changes.
- PRs are squash-merged, and the **PR title becomes the commit message**, so
  it must be a [Conventional Commit](https://www.conventionalcommits.org):
  `feat(map): follow a player`, `fix(cli): keep custom ports on upgrade`.
  `feat` and `fix` show up in the changelog; `chore`, `ci`, `test` and
  `style` don't. CI checks the title.
- Don't edit `CHANGELOG.md`; release-please writes it from PR titles. See
  [docs/RELEASING.md](docs/RELEASING.md).
- By contributing, you agree that your contribution is licensed under the
  [Apache License 2.0](LICENSE).

## Reporting bugs and security issues

For bugs, include your Beacon version (`beacon status`), the host OS and what
you expected to happen. For anything security related, don't open a public
issue: follow [SECURITY.md](SECURITY.md).

Everyone taking part is expected to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).
