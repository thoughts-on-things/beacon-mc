"use server";

import { revalidatePath } from "next/cache";
import { PRIVACY_SECTIONS } from "@thoughts-on-things/beacon-protocol";
import {
  beaconProfilePatchSchema,
  type BeaconProfilePatch,
} from "@thoughts-on-things/beacon-protocol/management";
import { requireAdmin } from "../auth-guards";
import { writeAudit } from "../audit";
import { upsertOnboardingSettings } from "../onboarding-settings";
import { parseOnboardingSettingsForm } from "../onboarding-settings-policy";
import {
  getAtlasListing,
  upsertAtlasListing,
} from "../atlas-listing";
import {
  getBeaconManagement,
  setBeaconListed,
  updateBeaconManagement,
} from "../atlas-management";
import {
  ATLAS_EDIT_SECTIONS,
  type AtlasEditSection,
} from "./atlas-edit-sections";

import type { SettingsSaveState } from "./settings-state";

function ok(extra: Partial<SettingsSaveState> = {}): SettingsSaveState {
  return { ok: true, savedAt: Date.now(), ...extra };
}

function fail(error: string): SettingsSaveState {
  return { ok: false, savedAt: Date.now(), error };
}

export async function saveOnboardingSettings(
  _prev: SettingsSaveState,
  formData: FormData,
): Promise<SettingsSaveState> {
  try {
    const me = await requireAdmin();
    const nextSettings = parseOnboardingSettingsForm(formData);

    upsertOnboardingSettings(nextSettings);
    writeAudit({
      actorUserId: me.session.user.id,
      verb: "settings.onboarding.update",
      args: { serverName: nextSettings.serverName, previewStyle: nextSettings.previewStyle },
      status: "ok",
      summary: "onboarding settings updated",
    });

    revalidatePath("/admin/settings");
    revalidatePath("/join");
    return ok();
  } catch (err) {
    return fail(errorMessage(err));
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Save failed.";
}

// Atlas is the authoritative owner of listing visibility and every profile
// field. The beacon authenticates with its registration credentials (env) and
// drives both surfaces from here; the local `atlas_listing` row is just a cache
// (the publisher's on/off gate and the slug).

function auditAtlas(
  actorUserId: string,
  args: Record<string, unknown>,
  summary: string,
): void {
  writeAudit({
    actorUserId,
    verb: "settings.atlas.update",
    args,
    status: "ok",
    summary,
  });
}

/**
 * Toggle the public directory listing. Atlas-first: visibility is written on
 * Atlas, and only on success is the local publisher gate flipped to match — so
 * the local `enabled` flag can never claim "listed" when Atlas disagrees.
 */
export async function setAtlasEnabled(
  _prev: SettingsSaveState,
  formData: FormData,
): Promise<SettingsSaveState> {
  try {
    const me = await requireAdmin();
    const listed = formData.has("enabled");

    const result = await setBeaconListed(listed);
    if (!result.ok) {
      return fail(
        result.error ??
          "Atlas wouldn't accept the change. Check that the beacon is registered.",
      );
    }

    const currentListing = getAtlasListing();
    upsertAtlasListing({
      ...currentListing,
      enabled: result.view.listed,
      slug: result.view.slug || currentListing.slug,
    });
    auditAtlas(
      me.session.user.id,
      { listed: result.view.listed },
      `atlas listing ${result.view.listed ? "enabled" : "disabled"}`,
    );
    revalidatePath("/admin");
    revalidatePath("/");
    return ok({ atlas: { listed: result.view.listed } });
  } catch (err) {
    return fail(errorMessage(err));
  }
}

/**
 * Toggle the "Publish interactive map" opt-in. Purely local: it flips the
 * publisher gate in the `atlas_listing` row that admin-rpc reads each tick —
 * no Atlas round-trip, since the Atlas simply reacts to receiving (or no
 * longer receiving) the Vantage capability. The map surfaces only when the
 * listing is enabled and the beacon's World-coordinates privacy is public.
 */
export async function setAtlasMapPublish(
  _prev: SettingsSaveState,
  formData: FormData,
): Promise<SettingsSaveState> {
  try {
    const me = await requireAdmin();
    const publishMap = formData.has("publishMap");

    upsertAtlasListing({ ...getAtlasListing(), publishMap });
    auditAtlas(
      me.session.user.id,
      { publishMap },
      `atlas Vantage stream ${publishMap ? "enabled" : "disabled"}`,
    );
    revalidatePath("/admin/atlas");
    return ok();
  } catch (err) {
    return fail(errorMessage(err));
  }
}

// --- Profile editor --------------------------------------------------------
//
// The editor submits one section at a time; each form's `_sections` marker names
// the slice it owns so a partial form never blanks columns it didn't render. The
// patch is built from form-data, validated by `beaconProfilePatchSchema` (the
// single authority on field constraints — form attributes are UX hints), then
// sent to Atlas.

function asText(fd: FormData, key: string): string {
  return String(fd.get(key) ?? "").trim();
}

function asNullableText(fd: FormData, key: string): string | null {
  const v = asText(fd, key);
  return v.length > 0 ? v : null;
}

function asList(fd: FormData, key: string): string[] {
  return asText(fd, key)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function asLines(fd: FormData, key: string): string[] {
  return asText(fd, key)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Parse the events textarea: one event per line as
 * `<ISO-datetime>|<title>[|<detail>]`. Blank/malformed rows are skipped;
 * `beaconProfilePatchSchema` is the authoritative validator.
 */
function asEvents(
  fd: FormData,
  key: string,
): Array<{ at: string; title: string; detail?: string }> {
  return asText(fd, key)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [at, title, ...rest] = line.split("|").map((p) => p.trim());
      if (!at || !title) return null;
      const detail = rest.join("|").trim();
      return detail.length > 0 ? { at, title, detail } : { at, title };
    })
    .filter(
      (e): e is { at: string; title: string; detail?: string } => e !== null,
    );
}

function buildLocation(fd: FormData, prefix: string) {
  return {
    region: asText(fd, `${prefix}.region`) || "na",
    countryCode: asText(fd, `${prefix}.countryCode`) || undefined,
    subdivisionCode: asText(fd, `${prefix}.subdivisionCode`) || undefined,
    locality: asText(fd, `${prefix}.locality`) || undefined,
  };
}

function buildPrivacy(fd: FormData) {
  return Object.fromEntries(
    PRIVACY_SECTIONS.map((s) => [s, asText(fd, `privacy.${s}`)]),
  );
}

/**
 * Apply the operator's edits to one section of the Atlas profile. Builds a
 * partial `BeaconProfilePatch`, validates it locally, then PATCHes Atlas (which
 * re-validates and is authoritative).
 */
export async function updateAtlasProfile(
  _prev: SettingsSaveState,
  formData: FormData,
): Promise<SettingsSaveState> {
  try {
    const me = await requireAdmin();

    const sections = new Set<AtlasEditSection>(
      asText(formData, "_sections")
        .split(",")
        .map((s) => s.trim())
        .filter((s): s is AtlasEditSection =>
          (ATLAS_EDIT_SECTIONS as readonly string[]).includes(s),
        ),
    );
    if (sections.size === 0) return fail("Nothing to save.");

    const raw: Record<string, unknown> = {};

    if (sections.has("identity")) {
      raw.name = asText(formData, "name");
      raw.description = asText(formData, "description");
      raw.mcAddress = asNullableText(formData, "mcAddress");
      raw.publicUrl = asNullableText(formData, "publicUrl");
      raw.iconUrl = asNullableText(formData, "iconUrl");
      raw.modpack = asNullableText(formData, "modpack");
      raw.tags = asList(formData, "tags");
      raw.language = asText(formData, "language") || "en";
      raw.joinPolicy = asText(formData, "joinPolicy") || "gated";

      if (raw.joinPolicy === "open" && !formData.has("confirmOpenAccess")) {
        const current = await getBeaconManagement();
        if (current?.profile.joinPolicy !== "open") {
          return fail(
            "Confirm public joining before saving. Open mode auto-approves verified Minecraft logins from Atlas.",
          );
        }
      }
    }

    if (sections.has("location")) {
      raw.serverLocation = buildLocation(formData, "serverLocation");
      raw.communityLocation = buildLocation(formData, "communityLocation");
    }

    if (sections.has("profile")) {
      raw.profileEnabled = formData.has("profileEnabled");
      raw.hostName = asNullableText(formData, "hostName");
      raw.vibe = asNullableText(formData, "vibe");
      raw.difficulty = asNullableText(formData, "difficulty");
      raw.discordUrl = asNullableText(formData, "discordUrl");
      raw.rules = asLines(formData, "rules");
      raw.noteBody = asNullableText(formData, "noteBody");
      raw.events = asEvents(formData, "events");
    }

    if (sections.has("privacy")) {
      raw.privacy = buildPrivacy(formData);
      raw.consentRoster = formData.has("consentRoster");
      raw.consentActivity = formData.has("consentActivity");
    }

    const parsed = beaconProfilePatchSchema.safeParse(raw);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join(".") || "field"}: ${i.message}`)
        .join("; ");
      return fail(detail);
    }

    const patch: BeaconProfilePatch = parsed.data;
    const result = await updateBeaconManagement(patch);
    if (!result.ok) return fail(result.error);

    auditAtlas(
      me.session.user.id,
      { sections: [...sections] },
      `atlas profile updated (${[...sections].join(", ")})`,
    );
    revalidatePath("/admin/atlas");
    revalidatePath("/");
    return ok({
      atlas: {
        listed: result.view.listed,
        profile: result.view.profile,
      },
    });
  } catch (err) {
    return fail(errorMessage(err));
  }
}
