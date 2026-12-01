// `_sections` rides on the profile editor form as a hidden input so the
// `updateAtlasProfile` action knows which slice of the listing the operator is
// updating. Each card in the editor submits exactly one. The literal-union type
// means a typo on either side fails typecheck rather than silently no-oping the
// patch.
//
// Lives outside the `"use server"` actions module, which may only export async
// functions — a runtime `const` array there is rejected by Next.js at load.
export const ATLAS_EDIT_SECTIONS = [
  "identity",
  "location",
  "profile",
  "privacy",
] as const;
export type AtlasEditSection = (typeof ATLAS_EDIT_SECTIONS)[number];
