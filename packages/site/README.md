# @thoughts-on-things/beacon-site

The content [beacon-mc.io](https://beacon-mc.io) serves for a Beacon release,
packaged so the site can pin it to an exact version:

| Path | What it is |
| --- | --- |
| `docs/` | Operator docs (MDX), from [`site/docs`](../../site/docs) |
| `CHANGELOG.md` | The release changelog |
| `installers/` | `install.sh`, `install.ps1` and `bootstrap.sh` from [`packages/cli`](../cli) |

Nothing here is meant to be imported as code. It is published with every
release by the `publish-packages` job (see [RELEASING.md](../../docs/RELEASING.md)).
