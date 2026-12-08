export type LinkedPresenceUser = {
  userId: string;
  role: "admin" | "player";
  status: "pending" | "approved" | "revoked";
};

// Live in-world stats for an online player, sampled from the game console. `health`
// and `food` are on Minecraft's raw 0–20 scale (20 = 10 hearts / 10
// drumsticks); `xpProgress` is 0–1 (fraction filled toward the next XP
// level); `dimension` is the resource id with the `minecraft:` namespace
// stripped (e.g. "overworld", "the_nether").
export type PlayerVitals = {
  health: number;
  food: number;
  xpLevel: number;
  xpProgress: number;
  dimension: string;
};

export type PresencePlayer = {
  mcUsername: string;
  mcUuid: string | null;
  online: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  linked: LinkedPresenceUser | null;
  // Non-null only for online players sampled from the server; null when offline,
  // when the online roster came from the status fallback, or when the
  // per-player `data get` sample failed.
  vitals: PlayerVitals | null;
};

export type ServerPresence = {
  checkedAt: string;
  source: "control" | "status" | "unavailable";
  online: PresencePlayer[];
  recent: PresencePlayer[];
  error: string | null;
};
