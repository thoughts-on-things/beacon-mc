import assert from "node:assert/strict";
import { test } from "node:test";
import type { MsmpClient } from "./msmp-client.js";
import { createMsmpControl, mojangUuidLookup } from "./msmp-control.js";

const STEVE_UUID = "8667ba71-b85a-4004-af54-457a9734eed7";

// A fake MSMP server holding the lists in memory, recording every call.
function fakeServer(initial: Record<string, unknown[]> = {}) {
  const lists: Record<string, unknown[]> = {
    "minecraft:allowlist": [],
    "minecraft:operators": [],
    "minecraft:bans": [],
    "minecraft:ip_bans": [],
    ...initial,
  };
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const client: MsmpClient = {
    async request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      calls.push({ method, ...(params ? { params } : {}) });
      if (method in lists) return lists[method] as T;
      const [list, op] = method.split("/") as [string, string];
      if (list in lists && op === "add") {
        lists[list] = [...lists[list]!, ...(params!.add as unknown[])];
        return lists[list] as T;
      }
      if (method === "minecraft:allowlist/remove") {
        const names = (params!.remove as Array<{ name: string }>).map((p) => p.name.toLowerCase());
        lists[list] = (lists[list] as Array<{ name: string }>).filter(
          (p) => !names.includes(p.name.toLowerCase()),
        );
        return lists[list] as T;
      }
      if (method === "minecraft:ip_bans/remove") {
        const ips = params!.ip as string[];
        lists[list] = (lists[list] as Array<{ ip: string }>).filter((b) => !ips.includes(b.ip));
        return lists[list] as T;
      }
      // Any other list mutation is ignored: the list comes back as it was.
      if (list in lists) return lists[list] as T;
      if (method === "minecraft:players") return [{ id: STEVE_UUID.replace(/-/g, ""), name: "Steve" }] as T;
      if (method === "minecraft:serversettings/max_players") return 20 as T;
      return undefined as T;
    },
    close: async () => {},
  };
  const lookupUuid = async (name: string) => (name.toLowerCase() === "steve" ? STEVE_UUID : null);
  return { control: createMsmpControl(client, { lookupUuid }), calls, lists };
}

test("allowlist add sends the real UUID, then reads the outcome off the returned list", async () => {
  const { control, calls } = fakeServer();
  assert.deepEqual(await control.allowlist.add("Steve"), {
    status: "changed",
    message: "Added Steve to the allowlist",
  });
  assert.deepEqual(calls.at(-1), {
    method: "minecraft:allowlist/add",
    params: { add: [{ id: STEVE_UUID, name: "Steve" }] },
  });
});

test("allowlist add is unchanged, with no mutation, when the player is already listed", async () => {
  const { control, calls } = fakeServer({ "minecraft:allowlist": [{ name: "steve" }] });
  assert.equal((await control.allowlist.add("Steve")).status, "unchanged");
  assert.deepEqual(calls.map((c) => c.method), ["minecraft:allowlist"]);
});

test("adding an unknown account is rejected before anything is sent", async () => {
  const { control, calls } = fakeServer();
  assert.deepEqual(await control.allowlist.add("Nobody"), {
    status: "rejected",
    message: "No Minecraft account named Nobody",
  });
  assert.deepEqual(calls, []);
});

test("a mutation the server ignores is reported as rejected", async () => {
  // The fake has no operators/remove handler, so the list comes back as it was.
  const { control } = fakeServer({ "minecraft:operators": [{ player: { name: "Steve" } }] });
  assert.deepEqual(await control.operators.remove("Steve"), {
    status: "rejected",
    message: "minecraft:operators/remove left the list unchanged",
  });
});

test("allowlist remove and list go by name", async () => {
  const { control } = fakeServer({ "minecraft:allowlist": [{ id: STEVE_UUID, name: "Steve" }] });
  assert.deepEqual(await control.allowlist.list(), ["Steve"]);
  assert.equal((await control.allowlist.remove("steve")).status, "changed");
  assert.deepEqual(await control.allowlist.list(), []);
});

test("a removal sends each listed entry as the server lists it", async () => {
  const { control, calls } = fakeServer({
    "minecraft:allowlist": [
      { id: STEVE_UUID, name: "Steve" },
      { id: "00000000-0000-0000-0000-000000000001", name: "STEVE" },
      { name: "Alex" },
    ],
  });
  await control.allowlist.remove("steve");
  assert.deepEqual(calls.at(-1)?.params, {
    remove: [
      { id: STEVE_UUID, name: "Steve" },
      { id: "00000000-0000-0000-0000-000000000001", name: "STEVE" },
    ],
  });
});

test("IP pardon sends MSMP's `ip` array", async () => {
  const { control, calls } = fakeServer({ "minecraft:ip_bans": [{ ip: "203.0.113.5" }] });
  assert.equal((await control.bans.pardonIp("203.0.113.5")).status, "changed");
  assert.deepEqual(calls.at(-1), { method: "minecraft:ip_bans/remove", params: { ip: ["203.0.113.5"] } });
});

test("bans carry Beacon as the source and a sanitized reason", async () => {
  const { control, calls } = fakeServer();
  await control.bans.ban("Steve", "griefing\nspawn");
  assert.deepEqual(calls.at(-1)?.params, {
    add: [{ player: { id: STEVE_UUID, name: "Steve" }, source: "Beacon", reason: "griefing spawn" }],
  });
});

test("players reports names, dashed UUIDs and the max", async () => {
  const { control } = fakeServer();
  assert.deepEqual(await control.players({ uuids: true }), {
    online: 1,
    max: 20,
    players: [{ name: "Steve", uuid: STEVE_UUID }],
  });
});

test("broadcast and tell send plain-text system messages", async () => {
  const { control, calls } = fakeServer();
  await control.broadcast([{ text: "Restart in ", color: "gold" }, { text: "5m" }]);
  await control.tell("Steve", "hi");
  assert.deepEqual(calls.slice(-2), [
    {
      method: "minecraft:server/system_message",
      params: { message: { message: { literal: "Restart in 5m" }, overlay: false } },
    },
    {
      method: "minecraft:server/system_message",
      params: {
        message: { message: { literal: "hi" }, overlay: false, receivingPlayers: [{ name: "Steve" }] },
      },
    },
  ]);
});

test("save and autosave map to their MSMP methods", async () => {
  const { control, calls } = fakeServer();
  await control.save({ flush: true });
  await control.setAutosave(false);
  assert.deepEqual(calls, [
    { method: "minecraft:server/save", params: { flush: true } },
    { method: "minecraft:serversettings/autosave/set", params: { enable: false } },
  ]);
});

test("unsafe names are refused before any request", async () => {
  const { control, calls } = fakeServer();
  await assert.rejects(control.allowlist.remove("bad name; op me"));
  assert.equal(calls.length, 0);
});

test("an entry with the right name but another UUID is re-added, not reported as present", async () => {
  const { control, calls } = fakeServer({
    "minecraft:allowlist": [{ id: "00000000-0000-0000-0000-000000000001", name: "Steve" }],
  });
  assert.equal((await control.allowlist.add("Steve")).status, "changed");
  assert.equal(calls.at(-1)?.method, "minecraft:allowlist/add");
});

test("a listed entry without a UUID still matches by name", async () => {
  const { control } = fakeServer({ "minecraft:operators": [{ player: { name: "Steve" } }] });
  assert.equal((await control.operators.add("Steve")).status, "unchanged");
});

test("mojangUuidLookup remembers a name for a few hours, then asks again", async () => {
  let t = 0;
  let asked = 0;
  const lookup = mojangUuidLookup({
    now: () => t,
    resolve: (async () => {
      asked += 1;
      return { status: "found", uuid: STEVE_UUID, name: "Steve" };
    }) as never,
  });
  assert.equal(await lookup("Steve"), STEVE_UUID);
  t += 60 * 60_000;
  assert.equal(await lookup("steve"), STEVE_UUID);
  assert.equal(asked, 1);
  t += 6 * 60 * 60_000;
  await lookup("Steve");
  assert.equal(asked, 2);
});
