# @thoughts-on-things/beacon-protocol

The wire contract between a [Beacon](https://beacon-mc.io) server and Beacon
Atlas, the public directory: Zod schemas and TypeScript types for heartbeats,
directory listings, beacon management, `beacon://` play links and the mod
relay.

```sh
pnpm add @thoughts-on-things/beacon-protocol
```

```ts
import { heartbeatSchema } from "@thoughts-on-things/beacon-protocol";
import { parsePlayUri } from "@thoughts-on-things/beacon-protocol/play";
```

| Entry point | Contents |
| --- | --- |
| `.` | Core schemas shared by beacons and the Atlas |
| `./directory` | The Atlas's read-only public directory API |
| `./management` | What an operator can edit on their beacon's Atlas record |
| `./play` | `beacon://` play link parsing and building |
| `./mod-relay` | The beacon to Atlas mod-provider gateway |
| `./publish` | The beacon-side projector that turns runtime state into a heartbeat |
| `./fixtures` | Canonical heartbeats both sides test against |

Versioned with Beacon releases. Source and issues:
[thoughts-on-things/beacon-mc](https://github.com/thoughts-on-things/beacon-mc/tree/main/packages/beacon-protocol).
