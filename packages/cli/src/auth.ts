import { readProjectEnv, writeProjectEnvValue } from "./project.js";

// `beacon auth` commands: register this beacon as an Atlas relying party and
// manage its client credentials. Atlas brokers Minecraft login; a beacon needs
// a client id/secret + its exact redirect URI registered before sign-in works.
// See docs/AUTH_BROKER.md.

const FETCH_TIMEOUT_MS = 10_000;

interface AuthEnv {
  issuer: string;
  appUrl: string;
  redirectUri: string;
  name: string;
  clientId: string;
  clientSecret: string;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

async function readAuthEnv(dir: string): Promise<AuthEnv | { error: string }> {
  let env: Map<string, string>;
  try {
    env = await readProjectEnv(dir);
  } catch {
    return { error: `No .env found in ${dir}. Run \`beacon init\` first.` };
  }
  const issuer = (env.get("BEACON_AUTH_ISSUER") ?? "").trim().replace(/\/+$/, "");
  const appUrl = (env.get("PUBLIC_APP_URL") ?? "").trim().replace(/\/+$/, "");
  if (!issuer) return { error: "BEACON_AUTH_ISSUER is not set in .env." };
  if (!appUrl) return { error: "PUBLIC_APP_URL is not set in .env." };
  return {
    issuer,
    appUrl,
    redirectUri: `${appUrl}/auth/atlas/callback`,
    name: (env.get("BEACON_INSTANCE") ?? "").trim() || hostOf(appUrl),
    clientId: (env.get("BEACON_AUTH_CLIENT_ID") ?? "").trim(),
    clientSecret: (env.get("BEACON_AUTH_CLIENT_SECRET") ?? "").trim(),
  };
}

async function postJson(
  url: string,
  body: unknown,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "beacon-cli" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const detail =
        typeof data.error === "string" ? data.error : `HTTP ${res.status}`;
      return { ok: false, error: detail };
    }
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: `could not reach ${url}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Structured outcome of {@link registerBeaconAuth}. No console I/O happens in the
 * core; callers (the CLI wrapper, `beacon up`, the Ink TUI) decide how to render.
 * On `error`, the message is a fully-composed human sentence so the CLI wrapper
 * can print `✖ ${error}` and reproduce its historical output exactly.
 */
export type RegisterBeaconAuthResult =
  | { status: "registered"; clientId: string; redirectUri: string; issuer: string }
  | { status: "already-registered"; clientId: string; issuer: string }
  | { status: "error"; error: string };

/**
 * Register (or re-register with --force) this beacon with Atlas. Writes
 * BEACON_AUTH_CLIENT_ID / BEACON_AUTH_CLIENT_SECRET into `.env`. Idempotent:
 * a no-op when already registered unless `force` is set.
 *
 * Console-free core: returns a structured result and never throws. Shared by the
 * `beacon auth register` CLI command, `beacon up`, and the onboarding TUI (whose
 * Ink renderer cannot tolerate stray console writes).
 */
export async function registerBeaconAuth(
  dir: string,
  opts: { force?: boolean } = {},
): Promise<RegisterBeaconAuthResult> {
  const env = await readAuthEnv(dir);
  if ("error" in env) {
    return { status: "error", error: env.error };
  }
  if (env.clientId && env.clientSecret && !opts.force) {
    return { status: "already-registered", clientId: env.clientId, issuer: env.issuer };
  }

  const result = await postJson(`${env.issuer}/api/auth/beacon/register`, {
    name: env.name,
    redirect_uris: [env.redirectUri],
  });
  if (!result.ok) {
    return { status: "error", error: `Registration failed: ${result.error}` };
  }
  const clientId = String(result.data.client_id ?? "");
  const clientSecret = String(result.data.client_secret ?? "");
  if (!clientId || !clientSecret) {
    return { status: "error", error: "Atlas did not return client credentials." };
  }
  try {
    await writeProjectEnvValue(dir, "BEACON_AUTH_CLIENT_ID", clientId);
    await writeProjectEnvValue(dir, "BEACON_AUTH_CLIENT_SECRET", clientSecret);
  } catch (err) {
    return {
      status: "error",
      error: `Registered with Atlas but could not write credentials to .env: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return { status: "registered", clientId, redirectUri: env.redirectUri, issuer: env.issuer };
}

/**
 * Register (or re-register with --force) this beacon with Atlas. Writes
 * BEACON_AUTH_CLIENT_ID / BEACON_AUTH_CLIENT_SECRET into `.env`. Idempotent:
 * a no-op when already registered unless `force` is set. Returns an exit code.
 *
 * Thin console wrapper over {@link registerBeaconAuth}.
 */
export async function beaconAuthRegister(
  dir: string,
  opts: { force?: boolean; quiet?: boolean } = {},
): Promise<number> {
  const result = await registerBeaconAuth(dir, { force: opts.force });
  switch (result.status) {
    case "error":
      console.error(`✖ ${result.error}`);
      return 1;
    case "already-registered":
      if (!opts.quiet) {
        console.log(
          `✓ Already registered with ${result.issuer} (client_id ${result.clientId}).\n` +
            `  Run \`beacon auth sync\` to update the redirect URI, or \`beacon auth register --force\` to re-register.`,
        );
      }
      return 0;
    case "registered":
      console.log(
        `✓ Registered with ${result.issuer}.\n` +
          `  client_id:    ${result.clientId}\n` +
          `  redirect URI: ${result.redirectUri}\n` +
          `  Credentials written to .env. Run \`beacon up\` (or \`beacon restart\`) to apply.`,
      );
      return 0;
  }
}

/**
 * Update this beacon's Atlas registration (its redirect URI / name) to match
 * the current PUBLIC_APP_URL, authenticated with the existing secret. Use after
 * changing the public URL. The secret is unchanged.
 */
export async function beaconAuthSync(dir: string): Promise<number> {
  const env = await readAuthEnv(dir);
  if ("error" in env) {
    console.error(`✖ ${env.error}`);
    return 1;
  }
  if (!env.clientId || !env.clientSecret) {
    console.error("✖ Not registered yet. Run `beacon auth register` first.");
    return 1;
  }
  const result = await postJson(`${env.issuer}/api/auth/beacon/register`, {
    client_id: env.clientId,
    client_secret: env.clientSecret,
    name: env.name,
    redirect_uris: [env.redirectUri],
  });
  if (!result.ok) {
    console.error(`✖ Sync failed: ${result.error}`);
    return 1;
  }
  console.log(
    `✓ Synced registration with ${env.issuer}.\n` +
      `  redirect URI: ${env.redirectUri}`,
  );
  return 0;
}

/**
 * Rotate this beacon's client secret. The old secret stops working immediately;
 * the new one is written to `.env`. Restart the beacon to apply.
 */
export async function beaconAuthRotateSecret(dir: string): Promise<number> {
  const env = await readAuthEnv(dir);
  if ("error" in env) {
    console.error(`✖ ${env.error}`);
    return 1;
  }
  if (!env.clientId || !env.clientSecret) {
    console.error("✖ Not registered yet. Run `beacon auth register` first.");
    return 1;
  }
  const result = await postJson(`${env.issuer}/api/auth/beacon/rotate-secret`, {
    client_id: env.clientId,
    client_secret: env.clientSecret,
  });
  if (!result.ok) {
    console.error(`✖ Rotation failed: ${result.error}`);
    return 1;
  }
  const next = String(result.data.client_secret ?? "");
  if (!next) {
    console.error("✖ Atlas did not return a new secret.");
    return 1;
  }
  await writeProjectEnvValue(dir, "BEACON_AUTH_CLIENT_SECRET", next);
  console.log(
    "✓ Rotated client secret. The previous secret no longer works.\n" +
      "  New secret written to .env. Run `beacon restart` to apply.",
  );
  return 0;
}

/** Print the beacon's Atlas auth registration status and reachability. */
export async function beaconAuthStatus(dir: string): Promise<number> {
  const env = await readAuthEnv(dir);
  if ("error" in env) {
    console.error(`✖ ${env.error}`);
    return 1;
  }
  const registered = Boolean(env.clientId && env.clientSecret);
  console.log("Atlas auth broker");
  console.log(`  issuer:       ${env.issuer}`);
  console.log(`  redirect URI: ${env.redirectUri}`);
  console.log(`  client_id:    ${env.clientId || "(not registered)"}`);
  console.log(`  secret:       ${env.clientSecret ? "set" : "(not set)"}`);

  // Confirm the issuer is reachable and advertises the broker.
  try {
    const res = await fetch(`${env.issuer}/.well-known/openid-configuration`, {
      headers: { "user-agent": "beacon-cli" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.ok) {
      const cfg = (await res.json()) as { issuer?: string };
      const match = cfg.issuer?.replace(/\/+$/, "") === env.issuer;
      console.log(`  reachable:    yes${match ? "" : " (warning: issuer mismatch)"}`);
    } else {
      console.log(`  reachable:    no (HTTP ${res.status})`);
    }
  } catch {
    console.log("  reachable:    no (could not connect)");
  }
  return registered ? 0 : 1;
}
