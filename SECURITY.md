# Security policy

Beacon runs game servers on people's own machines, so we take security
reports seriously and appreciate responsible disclosure.

## Reporting a vulnerability

Please **do not open a public issue**. Instead, either:

- use GitHub's [private vulnerability reporting](https://github.com/thoughts-on-things/beacon-mc/security/advisories/new), or
- email **admin@beacon-mc.io**.

Include the affected version, a description of the issue, and steps to
reproduce it if you can. We aim to acknowledge reports within three business
days and will keep you updated until a fix ships. We're happy to credit you in
the release notes.

## Supported versions

Beacon is alpha. Security fixes land in the latest release only, so keep your
beacons current with `beacon upgrade`.

## Scope

This repository covers the beacon stack: the dashboard (`apps/web`),
`admin-rpc`, the CLI, the launcher and the shared packages. Issues in Beacon
Atlas (`beacon-mc.io`) are welcome through the same channels.

Areas where we especially want to hear about problems:

- anything that lets the public `web` service reach Docker, RCON or other
  privileged operations without going through `admin-rpc`'s allowlist;
- authentication, session or invite bypasses;
- ways for a beacon to leak data to Beacon Atlas beyond the documented public
  heartbeat.
