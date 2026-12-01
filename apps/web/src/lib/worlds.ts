import "server-only";

import {
  getActiveWorldInfo,
  type ActiveWorldInfo,
} from "@beacon/shared/worlds-service";
import { db } from "@/db/client";

/** Reads the active world's name + admin-curated metadata + staged
 *  details directly from the shared sqlite. No RPC: the metadata layer
 *  is plain settings KV, so any approved user can render this on the
 *  home page without crossing the admin-rpc privilege boundary. */
export function getActiveWorldPublic(): ActiveWorldInfo {
  return getActiveWorldInfo(db);
}
