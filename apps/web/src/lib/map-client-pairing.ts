import "server-only";

import { db } from "@/db/client";
import { createMapClientPairingService } from "@/lib/map-client-pairing-core";

export const mapClientPairing = createMapClientPairingService(db);
