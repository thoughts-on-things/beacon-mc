"use client";

import {
  useActionState,
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { LockKeyhole, Save, TriangleAlert } from "lucide-react";

import {
  PRIVACY_SECTIONS,
  REGIONS,
  type PrivacySection,
} from "@thoughts-on-things/beacon-protocol";
import type { BeaconProfile } from "@thoughts-on-things/beacon-protocol/management";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Input,
  Label,
  NativeSelect,
  Switch,
  Textarea,
} from "@thoughts-on-things/beacon-ui";

import { updateAtlasProfile } from "@/lib/actions/settings";
import { atlasProfileState } from "@/lib/atlas-settings-state";
import {
  INITIAL_SETTINGS_SAVE,
  type SettingsSaveState,
} from "@/lib/actions/settings-state";
import { type AtlasEditSection } from "@/lib/actions/atlas-edit-sections";
import { FormAlert } from "@/components/form-alert";

const DIFFICULTIES = ["peaceful", "easy", "normal", "hard", "hardcore"] as const;
const PRIVACY_LEVELS = ["public", "members", "hidden"] as const;
const PRIVACY_LABELS: Record<PrivacySection, string> = {
  coords: "World coordinates",
  roster: "Member roster",
  activity: "Recent activity",
  mods: "Mods & plugins",
  perf: "Server performance",
};

/**
 * Multi-section editor for the beacon's listing (identity, location, profile,
 * privacy/consent). Each section is its own `<form>` so a save in one card can't
 * blank another; the `_sections` hidden input tells `updateAtlasProfile` which
 * slice it owns. Renders entirely from the live `BeaconProfile`.
 */
export function ProfileEditor({ profile }: { profile: BeaconProfile }) {
  const [currentProfile, setCurrentProfile] = useState(profile);
  const [formVersions, setFormVersions] = useState<
    Record<AtlasEditSection, number>
  >({
    identity: 0,
    location: 0,
    profile: 0,
    privacy: 0,
  });
  const handleProfileSaved = useCallback(
    (section: AtlasEditSection, nextProfile: BeaconProfile) => {
      setCurrentProfile(nextProfile);
      setFormVersions((versions) => ({
        ...versions,
        [section]: versions[section] + 1,
      }));
    },
    [],
  );

  return (
    <div className="flex flex-col gap-4">
      <AccessModeSummary joinPolicy={currentProfile.joinPolicy} />

      <Section
        title="Directory identity"
        description="Name, address, tags, and access mode shown on Atlas."
        sections="identity"
        formVersion={formVersions.identity}
        profile={currentProfile}
        onProfileSaved={handleProfileSaved}
      >
        <IdentityFields profile={currentProfile} />
      </Section>

      <Section
        title="Location"
        description="Community and server placement on the globe."
        sections="location"
        formVersion={formVersions.location}
        profile={currentProfile}
        onProfileSaved={handleProfileSaved}
      >
        <LocationFields profile={currentProfile} />
      </Section>

      <Section
        title="Profile page"
        description="Extra content for the Atlas profile page."
        sections="profile"
        formVersion={formVersions.profile}
        profile={currentProfile}
        onProfileSaved={handleProfileSaved}
      >
        <ProfileFields profile={currentProfile} />
      </Section>

      <Section
        title="Privacy & consent"
        description="Section visibility and opt-in player data."
        sections="privacy"
        formVersion={formVersions.privacy}
        profile={currentProfile}
        onProfileSaved={handleProfileSaved}
      >
        <PrivacyFields profile={currentProfile} />
      </Section>
    </div>
  );
}

function AccessModeSummary({
  joinPolicy,
}: {
  joinPolicy: BeaconProfile["joinPolicy"];
}) {
  const isOpen = joinPolicy === "open";
  return (
    <div
      className={
        isOpen
          ? "flex flex-col gap-3 rounded-block border border-warning/50 bg-warning/10 p-4 shadow-(--shadow-block-sm) sm:flex-row sm:items-start sm:justify-between"
          : "flex flex-col gap-3 rounded-block border border-border-strong bg-muted/25 p-4 shadow-(--shadow-block-sm) sm:flex-row sm:items-start sm:justify-between"
      }
    >
      <div className="flex items-start gap-3">
        <span
          className={
            isOpen
              ? "grid size-9 shrink-0 place-items-center rounded-block border border-warning/45 bg-warning/15 text-warning"
              : "grid size-9 shrink-0 place-items-center rounded-block border border-border-strong bg-muted/45 text-text-secondary"
          }
        >
          {isOpen ? (
            <TriangleAlert className="size-4" aria-hidden />
          ) : (
            <LockKeyhole className="size-4" aria-hidden />
          )}
        </span>
        <div className="space-y-1.5">
          <p className="font-pixel text-sm font-semibold uppercase tracking-[0.16em] text-foreground">
            {isOpen ? "Open access" : "Invite code"}
          </p>
          <p className="max-w-3xl text-sm leading-relaxed text-text-secondary">
            {isOpen
              ? "Verified Atlas visitors are approved automatically while the listing is live."
              : "New players need an invite code before Minecraft login."}
          </p>
        </div>
      </div>
      <Badge tone={isOpen ? "warning" : "muted"} className="self-start">
        {isOpen ? "Open" : "Gated"}
      </Badge>
    </div>
  );
}

function Section({
  title,
  description,
  sections,
  formVersion,
  profile,
  onProfileSaved,
  children,
}: {
  title: string;
  description: string;
  sections: AtlasEditSection;
  formVersion: number;
  profile: BeaconProfile;
  onProfileSaved: (section: AtlasEditSection, profile: BeaconProfile) => void;
  children: ReactNode;
}) {
  const [state, action, pending] = useActionState<SettingsSaveState, FormData>(
    updateAtlasProfile,
    INITIAL_SETTINGS_SAVE,
  );
  const savedProfile = atlasProfileState(profile, state);

  useEffect(() => {
    if (state.ok && state.atlas?.profile) onProfileSaved(sections, savedProfile);
  }, [onProfileSaved, savedProfile, sections, state.atlas?.profile, state.ok]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <form action={action} className="flex flex-col gap-4">
          <input type="hidden" name="_sections" value={sections} />
          <div key={formVersion} className="contents">
            {children}
          </div>
          {state.savedAt !== 0 ? (
            state.ok ? (
              <FormAlert tone="success">Saved.</FormAlert>
            ) : (
              <FormAlert tone="error">
                {state.error ?? "Save failed."}
              </FormAlert>
            )
          ) : null}
          <Button type="submit" disabled={pending} className="self-start">
            <Save />
            {pending ? "Saving…" : "Save"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function IdentityFields({ profile }: { profile: BeaconProfile }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <Field label="Server name" htmlFor="name">
        <Input
          id="name"
          name="name"
          required
          minLength={3}
          maxLength={48}
          defaultValue={profile.name}
        />
      </Field>
      <Field label="Language" htmlFor="language">
        <Input
          id="language"
          name="language"
          maxLength={16}
          defaultValue={profile.language}
        />
      </Field>
      <Field label="Description" htmlFor="description" className="sm:col-span-2">
        <Textarea
          id="description"
          name="description"
          maxLength={160}
          defaultValue={profile.description}
          placeholder="One line shown on directory cards (max 160 chars)."
        />
      </Field>
      <Field label="Minecraft address" htmlFor="mcAddress" optional>
        <Input
          id="mcAddress"
          name="mcAddress"
          maxLength={120}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          defaultValue={profile.mcAddress ?? ""}
          placeholder="play.example.com"
        />
      </Field>
      <Field label="Website URL" htmlFor="publicUrl" optional>
        <Input
          id="publicUrl"
          name="publicUrl"
          type="url"
          maxLength={200}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          defaultValue={profile.publicUrl ?? ""}
          placeholder="https://mc.example.com"
        />
      </Field>
      <JoinPolicyField initialPolicy={profile.joinPolicy} />
      <Field label="Modpack" htmlFor="modpack" optional>
        <Input
          id="modpack"
          name="modpack"
          maxLength={80}
          defaultValue={profile.modpack ?? ""}
        />
      </Field>
      <Field
        label="Icon URL"
        htmlFor="iconUrl"
        optional
        className="sm:col-span-2"
      >
        <Input
          id="iconUrl"
          name="iconUrl"
          type="url"
          maxLength={300}
          defaultValue={profile.iconUrl ?? ""}
          placeholder="https://…/icon.png"
        />
      </Field>
      <Field
        label="Tags"
        htmlFor="tags"
        className="sm:col-span-2"
        hint="Comma-separated. Shown on directory cards."
      >
        <Input
          id="tags"
          name="tags"
          defaultValue={profile.tags.join(", ")}
          placeholder="survival, vanilla+, cozy"
        />
      </Field>
    </div>
  );
}

function JoinPolicyField({
  initialPolicy,
}: {
  initialPolicy: BeaconProfile["joinPolicy"];
}) {
  const [joinPolicy, setJoinPolicy] =
    useState<BeaconProfile["joinPolicy"]>(initialPolicy);
  const selectingOpen = joinPolicy === "open";
  const requiresOpenAck = selectingOpen && initialPolicy !== "open";

  return (
    <div className="flex flex-col gap-3 sm:col-span-2">
      <Field
        label="Access mode"
        htmlFor="joinPolicy"
        hint="Invite code requires a code first. Open access approves verified Atlas visitors."
      >
        <NativeSelect
          id="joinPolicy"
          name="joinPolicy"
          value={joinPolicy}
          onChange={(event) =>
            setJoinPolicy(event.currentTarget.value as BeaconProfile["joinPolicy"])
          }
        >
          <option value="gated">Invite code</option>
          <option value="open">Open access</option>
        </NativeSelect>
      </Field>

      {selectingOpen ? (
        <div className="flex flex-col gap-3 rounded-block border border-warning/45 bg-warning/10 p-3.5">
          <div className="flex items-start gap-2.5">
            <TriangleAlert
              className="mt-0.5 size-4 shrink-0 text-warning"
              aria-hidden
            />
            <div className="space-y-1">
              <p className="font-pixel text-xs font-semibold uppercase tracking-[0.16em] text-warning">
                Open access approves visitors
              </p>
              <p className="text-sm leading-relaxed text-text-secondary">
                When the listing is live, verified Atlas visitors become
                approved players. Revoked players stay blocked.
              </p>
            </div>
          </div>
          {requiresOpenAck ? (
            <label className="flex items-start gap-2.5 rounded-block border border-warning/35 bg-background/35 p-3 text-sm leading-relaxed text-text-secondary">
              <input
                type="checkbox"
                name="confirmOpenAccess"
                required
                className="mt-0.5 size-4 shrink-0 accent-primary"
              />
              <span>
                I understand open access approves verified Atlas visitors without
                an invite.
              </span>
            </label>
          ) : null}
        </div>
      ) : (
        <div className="rounded-block border border-border bg-muted/20 p-3 text-sm leading-relaxed text-text-secondary">
          Invite codes keep Beacon in charge of approvals.
        </div>
      )}
    </div>
  );
}

function LocationFields({ profile }: { profile: BeaconProfile }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <LocationGroup
        label="Community location"
        description="Anchors your beacon on the globe."
        prefix="communityLocation"
        value={profile.communityLocation}
      />
      <LocationGroup
        label="Server location"
        description="Where the server itself runs. Sets latency expectations."
        prefix="serverLocation"
        value={profile.serverLocation}
      />
    </div>
  );
}

function LocationGroup({
  label,
  description,
  prefix,
  value,
}: {
  label: string;
  description: string;
  prefix: string;
  value: {
    region: string;
    countryCode?: string;
    subdivisionCode?: string;
    locality?: string;
  };
}) {
  return (
    <div className="flex flex-col gap-3 rounded-block border border-border bg-muted/20 p-3">
      <div className="flex flex-col gap-0.5">
        <span className="font-pixel text-xs font-semibold uppercase tracking-[0.16em] text-text-secondary">
          {label}
        </span>
        <span className="text-xs text-text-muted">{description}</span>
      </div>
      <Field label="Region" htmlFor={`${prefix}.region`}>
        <NativeSelect
          id={`${prefix}.region`}
          name={`${prefix}.region`}
          defaultValue={value.region}
        >
          {REGIONS.map((r) => (
            <option key={r} value={r}>
              {r.toUpperCase()}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field
        label="Country (ISO α-2)"
        htmlFor={`${prefix}.countryCode`}
        optional
      >
        <Input
          id={`${prefix}.countryCode`}
          name={`${prefix}.countryCode`}
          maxLength={2}
          placeholder="US"
          defaultValue={value.countryCode ?? ""}
        />
      </Field>
      <Field
        label="State / province"
        htmlFor={`${prefix}.subdivisionCode`}
        optional
      >
        <Input
          id={`${prefix}.subdivisionCode`}
          name={`${prefix}.subdivisionCode`}
          maxLength={32}
          placeholder="NY"
          defaultValue={value.subdivisionCode ?? ""}
        />
      </Field>
      <Field label="City / metro" htmlFor={`${prefix}.locality`} optional>
        <Input
          id={`${prefix}.locality`}
          name={`${prefix}.locality`}
          maxLength={80}
          placeholder="New York"
          defaultValue={value.locality ?? ""}
        />
      </Field>
    </div>
  );
}

function ProfileFields({ profile }: { profile: BeaconProfile }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div className="flex items-center gap-2.5 rounded-block border border-border-strong bg-muted/30 px-3 py-2 shadow-(--shadow-block-sm) sm:col-span-2">
        <Switch
          id="profileEnabled"
          name="profileEnabled"
          defaultChecked={profile.profileEnabled}
        />
        <Label
          htmlFor="profileEnabled"
          className="cursor-pointer font-pixel text-xs font-semibold uppercase tracking-[0.16em] text-text-secondary"
        >
          Publish profile page
        </Label>
      </div>
      <Field label="Host name" htmlFor="hostName" optional>
        <Input
          id="hostName"
          name="hostName"
          maxLength={48}
          defaultValue={profile.hostName ?? ""}
        />
      </Field>
      <Field label="Vibe line" htmlFor="vibe" optional>
        <Input
          id="vibe"
          name="vibe"
          maxLength={48}
          placeholder="Survival · vanilla+"
          defaultValue={profile.vibe ?? ""}
        />
      </Field>
      <Field label="Difficulty" htmlFor="difficulty" optional>
        <NativeSelect
          id="difficulty"
          name="difficulty"
          defaultValue={profile.difficulty ?? ""}
        >
          <option value="">—</option>
          {DIFFICULTIES.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="Discord invite" htmlFor="discordUrl" optional>
        <Input
          id="discordUrl"
          name="discordUrl"
          maxLength={200}
          placeholder="https://discord.gg/…"
          defaultValue={profile.discordUrl ?? ""}
        />
      </Field>
      <Field
        label="House rules"
        htmlFor="rules"
        className="sm:col-span-2"
        hint="One rule per line."
        optional
      >
        <Textarea
          id="rules"
          name="rules"
          className="min-h-28"
          defaultValue={profile.rules.join("\n")}
        />
      </Field>
      <Field
        label="Pinned host note"
        htmlFor="noteBody"
        className="sm:col-span-2"
        optional
      >
        <Textarea
          id="noteBody"
          name="noteBody"
          maxLength={600}
          defaultValue={profile.noteBody ?? ""}
        />
      </Field>
      <Field
        label="Upcoming events"
        htmlFor="events"
        className="sm:col-span-2"
        hint='One per line as "ISO-datetime | title | detail". Detail is optional. Example: 2026-06-12T20:00:00Z | Build night | Bring snacks.'
        optional
      >
        <Textarea
          id="events"
          name="events"
          className="min-h-24 font-mono text-xs"
          placeholder={`2026-06-12T20:00:00Z | Build night | Bring snacks\n2026-06-19T18:00:00Z | PvP tournament`}
          defaultValue={profile.events
            .map(
              (e) => `${e.at} | ${e.title}${e.detail ? ` | ${e.detail}` : ""}`,
            )
            .join("\n")}
        />
      </Field>
    </div>
  );
}

function PrivacyFields({ profile }: { profile: BeaconProfile }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {PRIVACY_SECTIONS.map((section) => (
          <Field
            key={section}
            label={PRIVACY_LABELS[section]}
            htmlFor={`privacy.${section}`}
          >
            <NativeSelect
              id={`privacy.${section}`}
              name={`privacy.${section}`}
              defaultValue={profile.privacy[section]}
            >
              {PRIVACY_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </NativeSelect>
          </Field>
        ))}
      </div>
      <div className="flex flex-col gap-2 rounded-block border border-border bg-muted/20 p-3">
        <p className="text-xs text-text-muted">
          Atlas drops player data when consent is off, even if a heartbeat sends
          it.
        </p>
        <label className="flex items-center gap-2.5 text-sm text-text-secondary">
          <Switch
            id="consentRoster"
            name="consentRoster"
            defaultChecked={profile.consentRoster}
          />
          Publish member roster
        </label>
        <label className="flex items-center gap-2.5 text-sm text-text-secondary">
          <Switch
            id="consentActivity"
            name="consentActivity"
            defaultChecked={profile.consentActivity}
          />
          Publish recent activity
        </label>
      </div>
    </div>
  );
}
