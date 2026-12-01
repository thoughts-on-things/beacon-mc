export const ATLAS_AUTH_FLOWS = [
  "sign-in",
  "join",
  "claim",
  "public-join",
] as const;

export type AtlasAuthFlow = (typeof ATLAS_AUTH_FLOWS)[number];

export function parseAtlasAuthFlow(value: string | null): AtlasAuthFlow {
  return ATLAS_AUTH_FLOWS.includes(value as AtlasAuthFlow)
    ? (value as AtlasAuthFlow)
    : "sign-in";
}

