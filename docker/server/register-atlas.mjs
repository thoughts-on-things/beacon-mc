// Registers this beacon with its Atlas on first boot, so players can sign in
// without running `beacon auth register` anywhere: the all-in-one image has no
// CLI host. Keeps the credentials in the secrets file on the volume, and
// re-syncs the redirect URI when PUBLIC_APP_URL changes.
//
// Never fails the boot: on any error it warns, and the next boot retries. Set
// BEACON_AUTH_CLIENT_ID and BEACON_AUTH_CLIENT_SECRET on the platform to
// manage the registration yourself.
//
//   node register-atlas.mjs <secrets-file>

import { readFileSync, renameSync, writeFileSync, appendFileSync } from "node:fs";

const [secretsFile] = process.argv.slice(2);
const env = process.env;

function readSecrets() {
  const values = new Map();
  for (const line of readFileSync(secretsFile, "utf8").split("\n")) {
    const eq = line.indexOf("=");
    if (eq > 0) values.set(line.slice(0, eq), line.slice(eq + 1));
  }
  return values;
}

function writeSecrets(values) {
  const text = [...values].map(([key, value]) => `${key}=${value}\n`).join("");
  writeFileSync(secretsFile + ".tmp", text, { mode: 0o600 });
  renameSync(secretsFile + ".tmp", secretsFile);
}

async function post(url, body) {
  const res = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

async function main() {
  if (env.BEACON_AUTH_CLIENT_ID && env.BEACON_AUTH_CLIENT_SECRET) return;
  appendFileSync(secretsFile, "", { mode: 0o600 });
  const issuer = (env.BEACON_AUTH_ISSUER ?? "").replace(/\/+$/, "");
  const appUrl = (env.PUBLIC_APP_URL ?? "").replace(/\/+$/, "");
  if (!issuer || !appUrl) return;
  if (/[\r\n]/.test(issuer + appUrl)) throw new Error("invalid Atlas or public URL");
  const redirectUri = `${appUrl}/auth/atlas/callback`;
  const name = env.BEACON_INSTANCE?.trim() || new URL(appUrl).host;
  const endpoint = `${issuer}/api/auth/beacon/register`;

  const secrets = readSecrets();
  // A registration belongs to exactly one issuer. Do not send existing
  // credentials to a different endpoint after a configuration change.
  const clientId =
    secrets.get("BEACON_AUTH_ISSUER") === issuer && secrets.get("BEACON_AUTH_CLIENT_ID");
  const clientSecret = secrets.get("BEACON_AUTH_CLIENT_SECRET");
  if (clientId && clientSecret) {
    if (secrets.get("BEACON_AUTH_REDIRECT_URI") === redirectUri) return;
    await post(endpoint, {
      client_id: clientId,
      client_secret: clientSecret,
      name,
      redirect_uris: [redirectUri],
    });
    secrets.set("BEACON_AUTH_REDIRECT_URI", redirectUri);
    writeSecrets(secrets);
    console.log(`beacon: updated the Atlas sign-in redirect to ${redirectUri}`);
    return;
  }

  const data = await post(endpoint, { name, redirect_uris: [redirectUri] });
  if (
    ![data.client_id, data.client_secret].every(
      (v) => typeof v === "string" && v && !/[\r\n\0]/.test(v),
    )
  ) {
    throw new Error("Atlas did not return client credentials");
  }
  secrets.set("BEACON_AUTH_ISSUER", issuer);
  secrets.set("BEACON_AUTH_CLIENT_ID", String(data.client_id));
  secrets.set("BEACON_AUTH_CLIENT_SECRET", String(data.client_secret));
  secrets.set("BEACON_AUTH_REDIRECT_URI", redirectUri);
  writeSecrets(secrets);
  console.log(`beacon: registered with ${issuer} for player sign-in`);
}

main().catch((err) => {
  console.warn(
    `beacon: could not register with the Atlas (${err.message}); player sign-in stays off until the next boot retries`,
  );
});
