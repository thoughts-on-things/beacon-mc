import assert from "node:assert/strict";
import { test } from "node:test";

import {
  attachDeepLinkListener,
  routeDeepLinkUrls,
  type DeepLinkAdapter,
} from "./deep-links";

test("routeDeepLinkUrls routes canonical play links with origin", () => {
  const seen: Array<{ loadoutId: string; beaconOrigin?: string }> = [];

  routeDeepLinkUrls(
    // A token in the link is ignored: access is authorized by the launcher's
    // own Beacon session, not a credential carried on the deep link.
    ["beacon://play/lo_dev?host=http%3A%2F%2Flocalhost%3A3000&token=ignored"],
    (loadoutId, beaconOrigin) => seen.push({ loadoutId, beaconOrigin }),
  );

  assert.deepEqual(seen, [
    { loadoutId: "lo_dev", beaconOrigin: "http://localhost:3000" },
  ]);
});

test("routeDeepLinkUrls still accepts legacy loadout-only links", () => {
  const seen: Array<{ loadoutId: string; beaconOrigin?: string }> = [];

  routeDeepLinkUrls(["beacon://play/lo_legacy"], (loadoutId, beaconOrigin) =>
    seen.push({ loadoutId, beaconOrigin }),
  );

  assert.deepEqual(seen, [{ loadoutId: "lo_legacy", beaconOrigin: undefined }]);
});

test("attachDeepLinkListener routes cold-start URLs before runtime ones", async () => {
  const calls: string[] = [];
  const seen: Array<{ loadoutId: string; beaconOrigin?: string }> = [];
  let runtimeHandler: ((urls: string[]) => void) | undefined;

  const adapter: DeepLinkAdapter = {
    async getCurrent() {
      calls.push("getCurrent");
      return ["beacon://play/lo_cold?host=https%3A%2F%2Fplay.example"];
    },
    async onOpenUrl(handler) {
      calls.push("onOpenUrl");
      runtimeHandler = handler;
      return () => calls.push("unlisten");
    },
  };

  const unlisten = await attachDeepLinkListener(adapter, (loadoutId, beaconOrigin) =>
    seen.push({
      loadoutId,
      ...(beaconOrigin ? { beaconOrigin } : {}),
    }),
  );
  if (!runtimeHandler) assert.fail("runtime handler was not registered");
  runtimeHandler(["beacon://play/lo_hot?host=http%3A%2F%2Flocalhost%3A3000"]);
  unlisten();

  assert.deepEqual(calls, ["onOpenUrl", "getCurrent", "unlisten"]);
  assert.deepEqual(seen, [
    { loadoutId: "lo_cold", beaconOrigin: "https://play.example" },
    { loadoutId: "lo_hot", beaconOrigin: "http://localhost:3000" },
  ]);
});

test("attachDeepLinkListener keeps a link opened during the startup lookup", async () => {
  const seen: string[] = [];
  let runtimeHandler: ((urls: string[]) => void) | undefined;
  const cold = "beacon://play/lo_cold";

  const adapter: DeepLinkAdapter = {
    async getCurrent() {
      // A second Play click lands while the startup URLs are being read, plus
      // a re-delivery of the cold-start URL itself.
      runtimeHandler?.(["beacon://play/lo_early", cold]);
      return [cold];
    },
    async onOpenUrl(handler) {
      runtimeHandler = handler;
      return () => {};
    },
  };

  await attachDeepLinkListener(adapter, (loadoutId) => seen.push(loadoutId));
  assert.deepEqual(seen, ["lo_cold", "lo_early"]);

  runtimeHandler?.(["beacon://play/lo_hot"]);
  assert.deepEqual(seen, ["lo_cold", "lo_early", "lo_hot"]);
});

test("attachDeepLinkListener still subscribes if startup URL lookup fails", async () => {
  const errors: unknown[] = [];
  let subscribed = false;

  const adapter: DeepLinkAdapter = {
    async getCurrent() {
      throw new Error("no startup URLs");
    },
    async onOpenUrl() {
      subscribed = true;
      return () => {};
    },
  };

  await attachDeepLinkListener(adapter, () => {}, (err) => errors.push(err));

  assert.equal(subscribed, true);
  assert.equal(errors.length, 1);
});
