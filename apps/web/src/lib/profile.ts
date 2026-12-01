import "server-only";
import {
  getPlayerProfile as getPlayerProfileShared,
  type PlayerProfile,
} from "@beacon/shared/profile-service";
import { db } from "@/db/client";

export type {
  PlayerProfile,
  ProfileStats,
} from "@beacon/shared/profile-service";

export function getPlayerProfile(args: {
  mcUsernameLower: string;
  activityLimit?: number;
}): PlayerProfile | null {
  return getPlayerProfileShared(db, args);
}
