# @thoughts-on-things/beacon-minecraft

Minecraft identity helpers used by [Beacon](https://beacon-mc.io) servers and
Beacon Atlas. Every entry point is a subpath:

| Entry point | Contents |
| --- | --- |
| `./beacon-auth` | Atlas auth broker primitives: PKCE, identity assertions and their verification |
| `./minecraft-auth` | Microsoft token to Xbox Live to Minecraft Services exchange |
| `./mc-identity` | Username lookups against Mojang's profile API |
| `./mc-skin` | Skin texture resolution from Mojang's own endpoints |
| `./server-list-ping` | The Server List Ping status handshake (online state, version, MOTD, players) |
| `./floodgate` | Bedrock identities under Floodgate (XUID to UUID) |

```sh
pnpm add @thoughts-on-things/beacon-minecraft
```

Versioned with Beacon releases. Source and issues:
[thoughts-on-things/beacon-mc](https://github.com/thoughts-on-things/beacon-mc/tree/main/packages/minecraft).
