import { parsePlayUri } from "@thoughts-on-things/beacon-protocol/play";

import { parseLoadoutUri } from "./nav";

export type DeepLinkLoadoutHandler = (
  loadoutId: string,
  beaconOrigin?: string,
) => void;

export type DeepLinkAdapter = {
  getCurrent: () => Promise<string[] | null>;
  onOpenUrl: (handler: (urls: string[]) => void) => Promise<() => void>;
};

export function routeDeepLinkUrls(
  urls: readonly string[],
  onLoadout: DeepLinkLoadoutHandler,
): void {
  for (const url of urls) {
    const target = parsePlayUri(url);
    if (target) {
      onLoadout(target.loadoutId, target.beaconOrigin);
      continue;
    }

    const id = parseLoadoutUri(url);
    if (id) onLoadout(id);
  }
}

/**
 * Route the cold-start URLs, then every runtime `beacon://` open. The runtime
 * listener is registered FIRST so a link opened while `getCurrent()` is in
 * flight isn't dropped; anything it receives meanwhile is held and replayed
 * after the cold-start URLs (skipping repeats of them), so order is preserved.
 */
export async function attachDeepLinkListener(
  adapter: DeepLinkAdapter,
  onLoadout: DeepLinkLoadoutHandler,
  onError: (err: unknown) => void = console.warn,
): Promise<() => void> {
  let held: string[] | null = [];
  const unlisten = await adapter.onOpenUrl((urls) => {
    if (held) held.push(...urls);
    else routeDeepLinkUrls(urls, onLoadout);
  });

  let current: string[] = [];
  try {
    current = (await adapter.getCurrent()) ?? [];
  } catch (err) {
    onError(err);
  }
  const early = held.filter((url) => !current.includes(url));
  held = null;
  routeDeepLinkUrls([...current, ...early], onLoadout);

  return unlisten;
}
