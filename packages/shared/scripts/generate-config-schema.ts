// Writes schemas/beacon.v1.json at the repo root: the JSON Schema editors
// validate beacon.yaml against. Generated from the zod schema in
// src/config, so run `pnpm schema:generate` after changing a config section;
// a test fails while the committed copy is stale.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beaconConfigJsonSchema } from "../src/config/index.js";

const out = fileURLToPath(new URL("../../../schemas/beacon.v1.json", import.meta.url));
writeFileSync(out, `${JSON.stringify(beaconConfigJsonSchema(), null, 2)}\n`);
console.log(`wrote ${out}`);
