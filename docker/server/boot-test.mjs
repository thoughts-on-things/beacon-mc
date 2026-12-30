// Boots the all-in-one image with a real Minecraft server and drives a first
// deploy end to end: Atlas registration and admin claim (against a stand-in
// Atlas on this host), then the operations that share files between Beacon and
// the game, then a redeploy onto the same volume. smoke.sh covers the
// container's permissions without downloading a server.
//
//   node docker/server/boot-test.mjs <image>
//
// Needs Docker and access to the Mojang and Paper download hosts.

import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const [image] = process.argv.slice(2);
if (!image) throw new Error("usage: boot-test.mjs <image>");

const MINECRAFT_VERSION = "26.3";
const ADMIN = { username: "BootTest", uuid: "00000000-0000-4000-8000-000000000001" };
const name = `beacon-boot-${randomBytes(4).toString("hex")}`;
const volume = `${name}-data`;

const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" });
const inContainer = (...args) => docker("exec", name, ...args);
const logs = () => execFileSync("bash", ["-c", 'docker logs "$1" 2>&1', "-", name], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

async function until(what, check, timeoutMs) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await check();
      if (value) {
        console.log(`ok: ${what} (${Math.round((Date.now() - started) / 1000)}s)`);
        return value;
      }
    } catch (err) {
      if (err.fatal) throw err;
      last = err;
    }
    await sleep(2_000);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ""}`);
}

// ---- stand-in Atlas: the endpoints of docs/AUTH_BROKER.md ----

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const client = { client_id: "boot-test", client_secret: randomBytes(16).toString("hex") };
const codes = new Map();
let registrations = 0;
let issuer;

function signJwt(claims) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "EdDSA", kid: "boot-test", typ: "JWT" })}.${encode(claims)}`;
  return `${body}.${sign(null, Buffer.from(body), privateKey).toString("base64url")}`;
}

const atlas = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const reply = (status, value) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  };
  switch (req.url) {
    case "/api/auth/beacon/register":
      registrations += 1;
      return reply(201, { ...client, ...JSON.parse(body), issuer });
    case "/api/auth/beacon/jwks":
      return reply(200, {
        keys: [{ ...publicKey.export({ format: "jwk" }), kid: "boot-test", alg: "EdDSA", use: "sig" }],
      });
    case "/api/auth/beacon/token": {
      const form = new URLSearchParams(body);
      const login = codes.get(form.get("code"));
      codes.delete(form.get("code"));
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (
        !login ||
        challenge !== login.challenge ||
        form.get("client_id") !== client.client_id ||
        form.get("client_secret") !== client.client_secret
      ) {
        return reply(400, { error: "invalid_grant" });
      }
      const now = Math.floor(Date.now() / 1000);
      return reply(200, {
        identity_assertion: signJwt({
          iss: issuer,
          aud: `beacon:${client.client_id}`,
          sub: `minecraft:${ADMIN.uuid}`,
          iat: now,
          exp: now + 60,
          nonce: login.nonce,
          mc_uuid: ADMIN.uuid,
          mc_username: ADMIN.username,
        }),
      });
    }
    default:
      return reply(404, { error: "not_found" });
  }
});

// ---- driving the beacon ----

let web;

function run() {
  docker(
    "run", "-d", "--name", name, "--stop-timeout", "60",
    "--add-host", "host.docker.internal:host-gateway",
    "-v", `${volume}:/data`, "-p", `127.0.0.1:${new URL(web).port}:3000`,
    "-e", "EULA=TRUE", "-e", `VERSION=${MINECRAFT_VERSION}`, "-e", `PUBLIC_APP_URL=${web}`,
    "-e", `BOOTSTRAP_ADMIN_USERNAME=${ADMIN.username}`,
    "-e", `BEACON_AUTH_ISSUER=${issuer}`, "-e", `BEACON_ATLAS_URL=${issuer}`,
    image,
  );
}

let adminToken;
/** Calls admin-rpc from inside the container, where it listens on loopback. */
function adminRpc(path, body) {
  adminToken ??= inContainer("sed", "-n", "s/^ADMIN_RPC_TOKEN=//p", "/data/.beacon-state/secrets.env").trim();
  return JSON.parse(
    inContainer(
      "curl", "-sS", `http://127.0.0.1:8080${path}`,
      "-H", `authorization: Bearer ${adminToken}`,
      ...(body ? ["-H", "content-type: application/json", "-d", JSON.stringify(body)] : []),
    ),
  );
}

let adminUserId;
function rpc(verb, args = {}) {
  const res = adminRpc(`/rpc/${verb}`, { args, caller: { userId: adminUserId, requestId: "boot-test" } });
  assert(res.ok, `${verb}: ${JSON.stringify(res.error)}`);
  return res.result;
}

/** Runs an operation to completion and returns its result. */
async function operation(what, verb, args) {
  const { operationId } = rpc(verb, args);
  return until(what, () => {
    const { operation: op, log } = rpc("operations.get", { id: operationId });
    if (op.status === "succeeded") return JSON.parse(op.resultJson ?? "{}") ?? {};
    if (op.status === "failed" || op.status === "canceled") {
      const lines = log.map((entry) => `  ${entry.level}: ${entry.message}`).join("\n");
      throw Object.assign(new Error(`${what} ${op.status}: ${op.errorMessage}\n${lines}`), { fatal: true });
    }
    return false;
  }, 5 * 60_000);
}

const serverOnline = (timeoutMs) =>
  until("Minecraft server answers a status ping", () => adminRpc("/server/status").status === "online", timeoutMs);

async function claimAdmin() {
  const token = await until("claim link", () => logs().match(/\/claim\?token=(\S+)/)?.[1], 60_000);
  const get = (url, cookie) =>
    fetch(url, { redirect: "manual", headers: cookie ? { cookie } : {} });
  const cookies = (res) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

  await until("dashboard", async () => (await get(`${web}/claim?token=${token}`)).status === 200, 60_000);
  const start = await get(`${web}/auth/atlas/start?flow=claim&token=${token}`);
  const authorize = new URL(start.headers.get("location"), web);
  assert(authorize.origin === new URL(issuer).origin, `sign-in went to ${authorize}`);
  assert(authorize.searchParams.get("client_id") === client.client_id, "sign-in used another client");

  const code = randomBytes(8).toString("hex");
  codes.set(code, {
    nonce: authorize.searchParams.get("nonce"),
    challenge: authorize.searchParams.get("code_challenge"),
  });
  const callback = new URL(authorize.searchParams.get("redirect_uri"));
  callback.search = new URLSearchParams({ code, state: authorize.searchParams.get("state") });
  const done = await get(callback, cookies(start));
  const landed = done.headers.get("location") ?? "";
  assert(new URL(landed, web).pathname === "/welcome", `claim landed on ${landed}`);
  assert((await get(`${web}/admin`, cookies(done))).status === 200, "claimed admin can't open /admin");
  const server = await get(`${web}/admin/server`, cookies(done));
  assert(server.status === 200, `/admin/server returned ${server.status}`);
  assert((await server.text()).includes("Change version"), "/admin/server didn't render the version card");
  console.log("ok: claimed the admin account through the Atlas flow");

  adminUserId = inContainer(
    "node", "-e",
    `const D=require("/opt/beacon/admin-rpc/apps/admin-rpc/node_modules/better-sqlite3");
     console.log(new D(process.argv[1],{readonly:true}).prepare("select user_id from user_profile").pluck().get())`,
    "/data/.beacon-state/db/db.sqlite",
  ).trim();
}

const failures = [];
/** Records a failure and carries on, so one run reports everything broken. */
async function step(what, fn) {
  try {
    await fn();
  } catch (err) {
    failures.push(what);
    console.error(`FAILED: ${what}: ${err.message}`);
  }
}

async function main() {
  await new Promise((resolve) => atlas.listen(0, "0.0.0.0", resolve));
  issuer = `http://host.docker.internal:${atlas.address().port}`;
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  web = `http://localhost:${probe.address().port}`;
  await new Promise((resolve) => probe.close(resolve));

  run();
  await serverOnline(5 * 60_000);
  await claimAdmin();
  assert(registrations === 1, `registered with the Atlas ${registrations} times`);

  await step("map", () =>
    until("live map", () => {
      const status = rpc("map.status");
      if (status.state === "ready") return true;
      throw new Error(`${status.state}: ${status.lastMessage}`);
    }, 3 * 60_000));

  await step("backup and restore", async () => {
    // Minecraft writes player data as 0600, like this stand-in.
    const player = "/data/world/players/data/boot-test.dat";
    const asGame = (script) => docker("exec", "-u", "minecraft", name, "sh", "-ec", `umask 077; ${script}`);
    asGame(`mkdir -p "$(dirname ${player})"; echo before > ${player}`);
    await operation("backup", "snapshot.create", { kind: "full" });
    asGame(`echo after > ${player}`);
    const [snapshot] = rpc("snapshot.list").snapshots;
    await operation("restore", "snapshot.restore", {
      snapshotId: snapshot.manifest.id,
      restoreWorld: true,
      restoreConfig: false,
      safetySnapshot: false,
    });
    assert(asGame(`cat ${player}`).trim() === "before", "the restore did not bring back player data");
    asGame(`echo again > ${player}`);
    asGame("cat /data/world/level.dat > /dev/null");
    await serverOnline(2 * 60_000);
  });

  await step("restart", () => operation("restart", "lifecycle.restart", {}));
  await step("settings change", async () => {
    await operation("settings change", "lifecycle.recreate", { envOverrides: { MOTD: "Boot test" } });
    await serverOnline(2 * 60_000);
  });

  await step("graceful stop", () => {
    docker("stop", "--time", "60", name);
    const exit = docker("inspect", "-f", "{{.State.ExitCode}}", name).trim();
    assert(exit === "0", `container exited ${exit}`);
    const tail = logs().split("\n").slice(-60).join("\n");
    assert(
      tail.includes("Saving worlds") && tail.includes("server exited (code 0)"),
      `the server did not save and exit cleanly:\n${tail}`,
    );
    console.log("ok: graceful stop saved the world");
  });

  await step("redeploy", async () => {
    docker("rm", "-f", name);
    run();
    await serverOnline(5 * 60_000);
    assert(registrations === 1, "a redeploy registered with the Atlas again");
    assert(!logs().includes("ADMIN CLAIM LINK"), "a redeploy forgot the admin");
    const properties = inContainer("cat", "/data/server.properties");
    assert(properties.includes("motd=Boot test"), "a redeploy lost the applied settings");
    console.log("ok: a redeploy kept the world, admin, settings and registration");
  });

  assert(failures.length === 0, `failed: ${failures.join(", ")}`);
}

let failed = false;
try {
  await main();
  console.log("boot test passed");
} catch (err) {
  failed = true;
  console.error(err.message);
  try {
    console.error(logs().split("\n").slice(-200).join("\n"));
    console.error(inContainer("bash", "-c", "ls -la /data /data/world"));
  } catch {
    // The container may be gone; the error above is what matters.
  }
} finally {
  atlas.close();
  atlas.closeAllConnections();
  try {
    docker("rm", "-fv", name);
    docker("volume", "rm", volume);
  } catch {
    // Nothing left to clean up.
  }
}
process.exit(failed ? 1 : 0);
