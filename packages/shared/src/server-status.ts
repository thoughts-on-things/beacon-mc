export type MinecraftStatusSamplePlayer = {
  id?: string;
  name: string;
};

export type MinecraftServerStatus = {
  status: "online" | "offline";
  // How online state was determined. "ping" is the Server List Ping (the
  // normal path, rich data); "rcon" is the RCON `list` fallback used when the
  // server isn't answering pings (stealth mode) but is still reachable on the
  // private network.
  source: "ping" | "rcon" | "sleep";
  // True when Beacon's compatibility fallback has suspended Java. The
  // container is healthy and the next player/admin connection wakes it.
  sleeping: boolean;
  // The server is up but not answering Server List Pings — i.e. stealth mode
  // (enable-status=false). It stays joinable and Beacon still tracks it over
  // RCON; it's just invisible to server-list crawlers and scanners.
  stealth: boolean;
  checkedAt: string;
  latencyMs: number | null;
  version: {
    name: string | null;
    protocol: number | null;
  };
  motd: string | null;
  players: {
    online: number | null;
    max: number | null;
    sample: MinecraftStatusSamplePlayer[];
  };
  error: string | null;
  diagnostics: {
    host: string;
    port: number;
    timeoutMs: number;
  };
};
