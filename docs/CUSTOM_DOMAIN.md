# Custom domain

Give players a friendly address to connect to (e.g. `mc.example.com`) instead
of the host's raw IP.

This covers the **Minecraft game server** on `MC_HOST_PORT` (usually TCP
25565). The web dashboard is separate; see [The dashboard](#the-dashboard)
below.

## How it works

Minecraft is public at the host's public IP on `MC_HOST_PORT`. A custom domain
is just a DNS record pointing a subdomain at that IP. No server-side change is
needed.

## 1. Point the subdomain at the host

In your DNS provider, add an **A record**:

| Field | Value |
| ----- | ----- |
| Type  | `A` |
| Name  | `mc` |
| Value | the host's public IPv4 |
| TTL   | default |

If the host has IPv6, add a matching **AAAA** record so IPv6 clients resolve.

Players connect with just the hostname (no port, since 25565 is the default):

```
mc.example.com
```

> [!WARNING]
> **Cloudflare users: turn the proxy off.** Set the record to **DNS only**
> (gray cloud, not orange). Cloudflare's proxy is HTTP-only; Minecraft's
> protocol is raw TCP and gets silently dropped through an orange cloud. This
> is the most common "I added the record and it still won't connect" cause.

## 2. Tell the dashboard the friendly address

The dashboard's *How to join* panel shows players which address to connect
to. Point it at the new domain. In `.env`:

```sh
MC_PUBLIC_HOST=mc.example.com
```

Restart the web app so it picks up the change:

```sh
docker compose restart web
```

Without this, the panel falls back to the `PUBLIC_APP_URL` hostname.
`MC_PUBLIC_PORT` stays unset on the default port.

## 3. Verify

DNS can take a few minutes to propagate.

```sh
dig +short mc.example.com
nc -vz mc.example.com 25565
```

Then add the server in a Minecraft client and confirm it connects.

## Non-default port

Skip this if you're on `25565`. If you've remapped Minecraft to a non-standard
port and want players to omit the port, add an **SRV record**:

| Field | Value |
| ----- | ----- |
| Type     | `SRV` |
| Name     | `_minecraft._tcp.mc` |
| Priority | `0` |
| Weight   | `0` |
| Port     | the port Minecraft is published on |
| Target   | `mc.example.com` |

With SRV, players still connect with `mc.example.com` and the client
discovers the port. Without it, they'd type `mc.example.com:<port>`. Also set
`MC_HOST_PORT` and `MC_PUBLIC_PORT` in `.env` so Docker publishes the right
port and the *How to join* panel shows it. New CLI-created beacons do this
automatically.

## The dashboard

By default the dashboard is exposed through Tailscale Funnel on
`https://mc.<tailnet>.ts.net`. Funnel can't use a custom domain; it binds the
TLS certificate to the `ts.net` name.

**Custom-domain mode** swaps Funnel for a [Caddy](https://caddyserver.com)
reverse proxy. The same domain works as the Minecraft address too. One A
record covers both the dashboard (`:443`) and the game server (`:25565`).

For multiple beacons on one VPS, custom-domain mode uses a **shared ingress**: a
single standalone `beacon-ingress` Caddy container owns host TCP 80/443 and
reverse-proxies every custom-domain beacon by hostname. New beacons join it
automatically (the `custom-domain-shared` profile), so a second
`public.example.com` beacon coexists with a first `friends.example.com` beacon
without a port conflict. The CLI manages the ingress Caddyfile and reloads it on
every `up`/`down`/`ingress sync`.

A beacon created before shared ingress runs its own per-stack Caddy that owns
80/443 directly and cannot coexist with the shared ingress. `beacon up`/`doctor`
flags this as an **Ingress coexistence** failure; resolve it by migrating the
older beacon with `beacon ingress migrate --dir <path>` (it copies the existing
Let's Encrypt cert state into the shared ingress, so no new issuance is needed).
Tailscale mode remains the zero-config alternative — each beacon gets its own
tailnet hostname and isolated sidecar with no shared host ports at all.

### 1. Point the domain at the host

A record (and AAAA if you have IPv6) at the host's public IP, same as step 1
above.

> [!WARNING]
> Cloudflare users: this record also needs to be **DNS only** (gray cloud).
> The orange-cloud proxy breaks raw TCP and interferes with Caddy's Let's
> Encrypt challenge.

### 2. Open the firewall

Caddy needs inbound **TCP 80 and 443**. 80 for the HTTP→HTTPS redirect and
the ACME challenge, 443 for the dashboard. Open both in the OS firewall and
the cloud provider's security list, same as the change you made for `25565`.

### 3. Switch the stack to custom-domain mode

In `.env`:

```sh
COMPOSE_PROFILES=custom-domain
BEACON_DOMAIN=friends.example.com
PUBLIC_APP_URL=https://friends.example.com
BEACON_ACME_EMAIL=ops@example.com
```

`BEACON_DOMAIN` is the bare hostname; `PUBLIC_APP_URL` is the same name as an
`https://` URL. `BEACON_ACME_EMAIL` is the ACME account contact — see
[Cert issuers and rate limits](#cert-issuers-and-rate-limits) below for why
it matters. Leave `TS_AUTHKEY` blank. Restart:

```sh
beacon up         # or: docker compose up -d
```

The CLI can write all four for you:

```sh
beacon create --yes --mode custom --app-url https://friends.example.com \
  --acme-email ops@example.com
```

### 4. First boot

Caddy obtains the certificate on first start. This takes 30 to 60 seconds;
until it lands the dashboard returns `502`. That's expected. Tail it with
`docker compose logs -f caddy`.

> [!NOTE]
> Switching ingress mode changes the dashboard's origin, so existing login
> sessions are invalidated. Everyone signs in again on the new URL.

### Cert issuers and rate limits

Caddy tries Let's Encrypt first. If LE is unavailable for the domain — most
commonly because of the **5-certificates-per-week-per-identifier** rate limit
that trips after a handful of redeploys on the same domain — Caddy
automatically falls through to **ZeroSSL** as a second issuer.

For the fallback to work, ZeroSSL needs an EAB-bound account. Caddy
auto-provisions that EAB on your behalf if (and only if) `BEACON_ACME_EMAIL`
is set, which is why custom-domain mode treats it as required. Use a real
inbox you read — both CAs send expiry and revocation notices to it.

Two things help you avoid hitting the LE rate limit in the first place:

- **`beacon nuke` preserves Caddy's cert state by default.** The cert and
  ACME account survive a nuke/redeploy cycle on the same domain, so
  iterating doesn't burn issuances. Pass `--include-ingress-state` if you
  actually want to wipe it (decommissioning the host, switching CA, etc.).
- **If you do trip the limit**, switching to a fresh subdomain (different
  identifier, fresh counter) is the fastest unblock. Update `BEACON_DOMAIN`
  + `PUBLIC_APP_URL` in `.env`, add the new A record, and restart `caddy`
  and `web`. With `BEACON_ACME_EMAIL` set, ZeroSSL is also a valid path —
  Caddy will obtain a trusted cert without changing the domain.

See [../ARCHITECTURE.md](../ARCHITECTURE.md) for how the ingress modes fit
the topology.
