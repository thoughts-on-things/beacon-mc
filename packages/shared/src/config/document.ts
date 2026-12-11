// The `beacon.yaml` document: a beacon's configuration as code.
//
// The document is a thin envelope around per-section specs. Every section's
// schema is derived from the admin-rpc verb that writes it (see sections.ts),
// so the file format can never drift from what the dashboard accepts. This
// module only knows the envelope; it stays free of section details so the JSON
// Schema generator, the CLI and the web API all share one definition.

import { z } from "zod";

import { CONFIG_SECTIONS, type ConfigSectionKey } from "./sections.js";

export const CONFIG_API_VERSION = "beacon-mc.io/v1";
export const CONFIG_KIND = "Beacon";

// Where editors fetch the JSON Schema from. Pinned to `main`: the schema is
// additive within one apiVersion, so the newest one validates every older file.
export const CONFIG_SCHEMA_URL =
  "https://raw.githubusercontent.com/thoughts-on-things/beacon-mc/main/schemas/beacon.v1.json";

export const CONFIG_SECTION_KEYS = Object.keys(CONFIG_SECTIONS) as [
  ConfigSectionKey,
  ...ConfigSectionKey[],
];

const sectionKeySchema = z.enum(CONFIG_SECTION_KEYS);

function buildSpecSchema() {
  const shape = {} as {
    [K in ConfigSectionKey]: z.ZodOptional<(typeof CONFIG_SECTIONS)[K]["schema"]>;
  };
  for (const key of CONFIG_SECTION_KEYS) {
    (shape as Record<string, z.ZodType>)[key] = CONFIG_SECTIONS[key].schema
      .optional()
      .describe(CONFIG_SECTIONS[key].description);
  }
  return z.strictObject(shape);
}

export const beaconConfigSchema = z
  .strictObject({
    apiVersion: z.literal(CONFIG_API_VERSION),
    kind: z.literal(CONFIG_KIND),
    metadata: z
      .strictObject({
        name: z
          .string()
          .max(80)
          .optional()
          .describe("A label for this beacon. Informational only."),
      })
      .optional(),
    manage: z
      .array(sectionKeySchema)
      .optional()
      .describe(
        "Sections this file owns. They become read-only in the dashboard until removed from this list. Omitted sections can still be applied once without locking them.",
      ),
    spec: buildSpecSchema().describe(
      "Desired state, one key per section. A section you leave out is never read or changed.",
    ),
  })
  .superRefine((doc, ctx) => {
    for (const key of doc.manage ?? []) {
      if (doc.spec[key] === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["manage"],
          message: `"${key}" is managed but spec.${key} is missing`,
        });
      }
    }
  });

export type BeaconConfig = z.infer<typeof beaconConfigSchema>;
export type BeaconConfigSpec = BeaconConfig["spec"];

/** Parse a decoded document (YAML or JSON), returning readable issues. */
export function parseBeaconConfig(
  value: unknown,
): { ok: true; config: BeaconConfig } | { ok: false; issues: string[] } {
  const result = beaconConfigSchema.safeParse(value);
  if (result.success) return { ok: true, config: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => {
      const path = issue.path.map(String).join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    }),
  };
}

/** The JSON Schema editors validate `beacon.yaml` against. */
export function beaconConfigJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(beaconConfigSchema, {
    target: "draft-2020-12",
    io: "input",
    unrepresentable: "any",
  }) as Record<string, unknown>;
  return {
    $id: CONFIG_SCHEMA_URL,
    title: "Beacon configuration",
    description:
      "A Beacon server's configuration as code. See https://beacon-mc.io/docs/manage/config-as-code",
    ...schema,
  };
}
