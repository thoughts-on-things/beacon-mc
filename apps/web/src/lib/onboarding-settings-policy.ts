export const ONBOARDING_SETTINGS_KEY = "onboarding";

export const PREVIEW_STYLES = ["grid", "forest", "cavern"] as const;
export type PreviewStyle = (typeof PREVIEW_STYLES)[number];

export type OnboardingChecklistItem = {
  title: string;
  body: string;
};

export type OnboardingSettings = {
  serverName: string;
  serverDescription: string;
  joinEyebrow: string;
  joinTitle: string;
  joinCopy: string;
  previewEnabled: boolean;
  previewStyle: PreviewStyle;
  previewTitle: string;
  previewCopy: string;
  checklist: OnboardingChecklistItem[];
};

export const DEFAULT_ONBOARDING_SETTINGS: OnboardingSettings = {
  serverName: "Beacon",
  serverDescription: "Private Minecraft server for approved friends.",
  joinEyebrow: "Private Minecraft server",
  joinTitle: "Join Beacon",
  joinCopy:
    "Your invite is ready. Sign in with Minecraft to claim your seat.",
  previewEnabled: true,
  previewStyle: "grid",
  previewTitle: "World access unlocks after approval",
  previewCopy:
    "This preview does not expose live player positions or unrestricted map browsing.",
  checklist: [
    {
      title: "Rules",
      body: "No griefing, keep chat readable, and respect shared builds.",
    },
    {
      title: "Install",
      body: "Use a current Java launcher and the server version shown here.",
    },
  ],
};

export function normalizeOnboardingSettings(input: unknown): OnboardingSettings {
  const record = isRecord(input) ? input : {};
  return {
    serverName: cleanString(record.serverName, DEFAULT_ONBOARDING_SETTINGS.serverName, 48),
    serverDescription: cleanString(
      record.serverDescription,
      DEFAULT_ONBOARDING_SETTINGS.serverDescription,
      160,
    ),
    joinEyebrow: cleanString(
      record.joinEyebrow,
      DEFAULT_ONBOARDING_SETTINGS.joinEyebrow,
      48,
    ),
    joinTitle: cleanString(record.joinTitle, DEFAULT_ONBOARDING_SETTINGS.joinTitle, 64),
    joinCopy: cleanString(record.joinCopy, DEFAULT_ONBOARDING_SETTINGS.joinCopy, 240),
    previewEnabled: parseBoolean(
      record.previewEnabled,
      DEFAULT_ONBOARDING_SETTINGS.previewEnabled,
    ),
    previewStyle: parsePreviewStyle(record.previewStyle),
    previewTitle: cleanString(
      record.previewTitle,
      DEFAULT_ONBOARDING_SETTINGS.previewTitle,
      80,
    ),
    previewCopy: cleanString(
      record.previewCopy,
      DEFAULT_ONBOARDING_SETTINGS.previewCopy,
      220,
    ),
    checklist: normalizeChecklist(record.checklist),
  };
}

export function parseOnboardingSettingsForm(formData: FormData): OnboardingSettings {
  return normalizeOnboardingSettings({
    serverName: formData.get("serverName"),
    serverDescription: formData.get("serverDescription"),
    joinEyebrow: formData.get("joinEyebrow"),
    joinTitle: formData.get("joinTitle"),
    joinCopy: formData.get("joinCopy"),
    // Unchecked checkboxes are absent from form data; absence means disabled.
    previewEnabled: formData.has("previewEnabled"),
    previewStyle: formData.get("previewStyle"),
    previewTitle: formData.get("previewTitle"),
    previewCopy: formData.get("previewCopy"),
    checklist: parseChecklistText(formData.get("checklistText")),
  });
}

export function checklistToText(checklist: OnboardingChecklistItem[]): string {
  return checklist.map((item) => `${item.title}: ${item.body}`).join("\n");
}

export function parseChecklistText(value: FormDataEntryValue | null): OnboardingChecklistItem[] {
  if (typeof value !== "string") return DEFAULT_ONBOARDING_SETTINGS.checklist;

  const items = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 6)
    .map((line, index) => {
      const separator = line.indexOf(":");
      if (separator === -1) {
        return {
          title: `Step ${index + 1}`,
          body: truncate(line, 160),
        };
      }
      return {
        title: cleanString(line.slice(0, separator), `Step ${index + 1}`, 36),
        body: cleanString(line.slice(separator + 1), line, 160),
      };
    });

  return items.length > 0 ? items : DEFAULT_ONBOARDING_SETTINGS.checklist;
}

function normalizeChecklist(value: unknown): OnboardingChecklistItem[] {
  if (!Array.isArray(value)) return DEFAULT_ONBOARDING_SETTINGS.checklist;
  const items = value
    .slice(0, 6)
    .map((item, index) => {
      if (!isRecord(item)) return null;
      return {
        title: cleanString(item.title, `Step ${index + 1}`, 36),
        body: cleanString(item.body, "", 160),
      };
    })
    .filter((item): item is OnboardingChecklistItem => Boolean(item?.body));

  return items.length > 0 ? items : DEFAULT_ONBOARDING_SETTINGS.checklist;
}

function parseBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (v === "on" || v === "true" || v === "1" || v === "yes") return true;
    if (v === "off" || v === "false" || v === "0" || v === "no" || v === "") {
      return false;
    }
  }
  if (value === null || value === undefined) return fallback;
  return Boolean(value);
}

function parsePreviewStyle(value: unknown): PreviewStyle {
  return PREVIEW_STYLES.includes(value as PreviewStyle)
    ? (value as PreviewStyle)
    : DEFAULT_ONBOARDING_SETTINGS.previewStyle;
}

function cleanString(value: unknown, fallback: string, maxLength: number): string {
  return typeof value === "string" && value.trim()
    ? truncate(value.trim(), maxLength)
    : fallback;
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength).trimEnd() : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
