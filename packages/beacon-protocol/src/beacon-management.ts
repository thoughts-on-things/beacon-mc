// The beacon management contract: what an operator can edit on their beacon's
// Atlas record, and the shape Atlas returns describing it. Single definition so
// `apps/web` (dashboard) and Beacon Atlas (endpoint) bind to one contract and
// can't drift. This is the authenticated control plane the operator drives by
// hand, separate from the per-tick wire heartbeat (`./publish`, `./index`).

import { z } from "zod";
import {
  communityLocationSchema,
  difficultySchema,
  eventEntrySchema,
  joinPolicySchema,
  privacySchema,
  sanitizeText,
  serverLocationSchema,
  type CommunityLocation,
  type Difficulty,
  type EventEntry,
  type JoinPolicy,
  type ProfilePrivacy,
  type ServerLocation,
} from "./index.js";

// ── Domain enums ─────────────────────────────────────────────────────────────
// Defined here (not in the Atlas schema) so table, endpoint, and dashboard all
// import one definition.

/**
 * Lifecycle of a beacon's directory presence. Staleness is NOT a value here: it
 * is derived from the latest heartbeat timestamp at read time so it can't drift
 * from a stored flag. `suspended` is the only non-`active` value written after
 * first heartbeat (moderation).
 */
export const BEACON_STATUSES = [
  "pending_verification",
  "active",
  "suspended",
] as const;
export type BeaconStatus = (typeof BEACON_STATUSES)[number];

/** Triage state of a public report filed against a beacon. */
export const REPORT_STATUSES = ["open", "reviewed", "dismissed"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

// ── Field validators ────────────────────────────────────────────────────────
//
// A "single line" field collapses whitespace and strips control chars
// (`sanitizeText`) before length is measured. The host note stays multiline so
// paragraphs survive. These are the authoritative server-side checks; a form's
// `maxLength`/`<select>` attributes are only UX hints.

const singleLineText = (min: number, max: number) =>
  z.string().transform(sanitizeText).pipe(z.string().min(min).max(max));

const optionalSingleLineText = (max: number) =>
  z.union([z.null(), singleLineText(1, max)]).optional();

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

const optionalHttpsUrl = (max: number) =>
  z
    .union([
      z.null(),
      z
        .string()
        .transform((v) => v.trim())
        .pipe(
          z
            .string()
            .min(1)
            .max(max)
            .refine(isHttpsUrl, { message: "must be a valid https:// URL" }),
        ),
    ])
    .optional();

/**
 * Validation contract for every operator-editable field, run on both sides
 * (dashboard before sending, Atlas endpoint before writing). All fields are
 * optional: the editor submits one section at a time, so a partial patch is
 * normal and only the fields sent are written. `status` is deliberately absent:
 * a beacon can flip its own `listed` visibility but cannot self-suspend —
 * moderation is Atlas-internal.
 */
export const beaconProfilePatchSchema = z.object({
  // Operator-controlled visibility. The primary public/private toggle.
  listed: z.boolean().optional(),

  // Directory identity.
  name: singleLineText(3, 48).optional(),
  description: z
    .string()
    .transform(sanitizeText)
    .pipe(z.string().max(160))
    .optional(),
  mcAddress: optionalSingleLineText(120),
  publicUrl: optionalHttpsUrl(200),
  iconUrl: optionalHttpsUrl(300),
  serverLocation: serverLocationSchema.optional(),
  communityLocation: communityLocationSchema.optional(),
  language: singleLineText(1, 16).optional(),
  joinPolicy: joinPolicySchema.optional(),
  tags: z.array(singleLineText(1, 40)).max(20).optional(),
  modpack: optionalSingleLineText(80),

  // Profile content.
  profileEnabled: z.boolean().optional(),
  hostName: optionalSingleLineText(48),
  vibe: optionalSingleLineText(48),
  difficulty: difficultySchema.nullable().optional(),
  discordUrl: optionalHttpsUrl(200),
  rules: z.array(singleLineText(1, 160)).max(40).optional(),
  noteBody: z.union([z.null(), z.string().max(600)]).optional(),
  events: z.array(eventEntrySchema).max(20).optional(),
  privacy: privacySchema.optional(),

  // Consent toggles for opt-in player-identity data the beacon may publish.
  consentRoster: z.boolean().optional(),
  consentActivity: z.boolean().optional(),
});

/** A partial edit to a beacon's management record. */
export type BeaconProfilePatch = z.infer<typeof beaconProfilePatchSchema>;

/**
 * The fully-resolved profile content (JSON columns parsed, optional structures
 * defaulted) the dashboard renders for editing and host-preview. No value is
 * ever undefined.
 */
export interface BeaconProfile {
  name: string;
  description: string;
  mcAddress: string | null;
  publicUrl: string | null;
  iconUrl: string | null;
  serverLocation: ServerLocation;
  communityLocation: CommunityLocation;
  language: string;
  joinPolicy: JoinPolicy;
  tags: string[];
  modpack: string | null;
  profileEnabled: boolean;
  hostName: string | null;
  vibe: string | null;
  difficulty: Difficulty | null;
  discordUrl: string | null;
  rules: string[];
  noteBody: string | null;
  events: EventEntry[];
  privacy: ProfilePrivacy;
  consentRoster: boolean;
  consentActivity: boolean;
}

/** The latest heartbeat summary, surfaced so the dashboard can show liveness. */
export interface ManagementSnapshot {
  /** Epoch ms of the last heartbeat, or null if the beacon has never sent one. */
  lastHeartbeatAt: number | null;
  online: boolean;
  playersOnline: number;
  playersMax: number;
}

/** A public report filed against this beacon, surfaced read-only to the host. */
export interface ManagementReport {
  id: string;
  reason: string;
  detail: string | null;
  status: ReportStatus;
  /** Epoch ms. */
  createdAt: number;
}

/**
 * The full management view of a beacon, returned by `GET /api/auth/beacon/me`:
 * identity + visibility + parsed profile (unredacted — the host's own view) +
 * latest liveness + reports. The dashboard renders entirely from this.
 */
export interface ManagementView {
  /** The `client_id`: the beacon's single identity. */
  id: string;
  /** Display name (also the registration name). */
  name: string;
  /** Public directory slug; the `/b/<slug>` profile lives here when listed. */
  slug: string;
  /** Absolute `<issuer>/b/<slug>` deep-link to the public profile. */
  profileUrl: string;
  /** Registered OAuth redirect URIs. */
  redirectUris: string[];
  /** Directory lifecycle. */
  status: BeaconStatus;
  /** Whether the operator has opted into public directory listing. */
  listed: boolean;
  /** Epoch ms. */
  createdAt: number;
  /** Epoch ms of the last secret rotation, or null. */
  rotatedAt: number | null;
  /** The parsed, editable profile content (host's unredacted view). */
  profile: BeaconProfile;
  /** Latest heartbeat summary, or null if never seen. */
  snapshot: ManagementSnapshot | null;
  /** Public reports filed against this beacon, newest first. */
  reports: ManagementReport[];
}
