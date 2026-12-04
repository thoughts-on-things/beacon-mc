import { Save, Settings as SettingsIcon } from "lucide-react";

import { PageHeader } from "@/components/app-chrome";
import { SettingsForm } from "@/components/settings-form";
import { saveOnboardingSettings } from "@/lib/actions/settings";
import { getOnboardingSettings } from "@/lib/onboarding-settings";
import {
  PREVIEW_STYLES,
  checklistToText,
} from "@/lib/onboarding-settings-policy";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@thoughts-on-things/beacon-ui";
import { Button } from "@thoughts-on-things/beacon-ui";
import { Field } from "@thoughts-on-things/beacon-ui";
import { Input } from "@thoughts-on-things/beacon-ui";
import { Label } from "@thoughts-on-things/beacon-ui";
import { Switch } from "@thoughts-on-things/beacon-ui";
import { Textarea } from "@thoughts-on-things/beacon-ui";
import { NativeSelect } from "@thoughts-on-things/beacon-ui";

export default async function SettingsPage() {
  const onboarding = getOnboardingSettings();

  return (
    <section>
      <PageHeader
        eyebrow={
          <>
            <SettingsIcon className="size-3.5" /> Admin
          </>
        }
        title="Onboarding settings"
        description="Configure the invite onboarding page without changing code."
      />

      <SettingsForm action={saveOnboardingSettings}>
        <Card>
          <CardHeader>
            <CardTitle>Server identity</CardTitle>
            <CardDescription>
              How the server presents itself on the join page.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Server name" htmlFor="serverName">
              <Input
                id="serverName"
                name="serverName"
                maxLength={48}
                defaultValue={onboarding.serverName}
              />
            </Field>
            <Field label="Server description" htmlFor="serverDescription">
              <Input
                id="serverDescription"
                name="serverDescription"
                maxLength={160}
                defaultValue={onboarding.serverDescription}
              />
            </Field>
          </CardContent>
        </Card>

        <Card className="mt-4">
          <CardHeader>
            <CardTitle>Join copy</CardTitle>
            <CardDescription>
              Shown above the form players fill out.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Eyebrow" htmlFor="joinEyebrow">
              <Input
                id="joinEyebrow"
                name="joinEyebrow"
                maxLength={48}
                defaultValue={onboarding.joinEyebrow}
              />
            </Field>
            <Field label="Headline" htmlFor="joinTitle">
              <Input
                id="joinTitle"
                name="joinTitle"
                maxLength={64}
                defaultValue={onboarding.joinTitle}
              />
            </Field>
            <Field
              label="Body copy"
              htmlFor="joinCopy"
              className="sm:col-span-2"
            >
              <Textarea
                id="joinCopy"
                name="joinCopy"
                maxLength={240}
                defaultValue={onboarding.joinCopy}
              />
            </Field>
          </CardContent>
        </Card>

        <Card className="mt-4">
          <CardHeader>
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1.5">
                <CardTitle>Preview panel</CardTitle>
                <CardDescription>
                  The map preview rendered next to the join form. Disable to
                  hide it from invitees entirely.
                </CardDescription>
              </div>
              <div className="flex items-center gap-2.5 rounded-block border border-border-strong bg-muted/30 px-3 py-2 shadow-(--shadow-block-sm)">
                <Switch
                  id="previewEnabled"
                  name="previewEnabled"
                  defaultChecked={onboarding.previewEnabled}
                />
                <Label
                  htmlFor="previewEnabled"
                  className="cursor-pointer font-pixel text-xs font-semibold uppercase tracking-[0.16em] text-text-secondary"
                >
                  Preview enabled
                </Label>
              </div>
            </div>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Treatment" htmlFor="previewStyle">
              <NativeSelect
                id="previewStyle"
                name="previewStyle"
                defaultValue={onboarding.previewStyle}
              >
                {PREVIEW_STYLES.map((style) => (
                  <option key={style} value={style}>
                    {style}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Headline" htmlFor="previewTitle">
              <Input
                id="previewTitle"
                name="previewTitle"
                maxLength={80}
                defaultValue={onboarding.previewTitle}
              />
            </Field>
            <Field
              label="Body copy"
              htmlFor="previewCopy"
              className="sm:col-span-2"
            >
              <Textarea
                id="previewCopy"
                name="previewCopy"
                maxLength={220}
                defaultValue={onboarding.previewCopy}
              />
            </Field>
          </CardContent>
        </Card>

        <Card className="mt-4">
          <CardHeader>
            <CardTitle>Onboarding checklist</CardTitle>
            <CardDescription>
              Each line becomes a checklist card. Format:{" "}
              <code className="rounded bg-muted/70 px-1 py-0.5 font-mono text-2xs text-text-secondary">
                Title: body copy
              </code>
              .
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Field label="Items" htmlFor="checklistText">
              <Textarea
                id="checklistText"
                name="checklistText"
                className="min-h-40"
                defaultValue={checklistToText(onboarding.checklist)}
              />
            </Field>
          </CardContent>
        </Card>

        <div className="mt-5">
          <Button type="submit" size="lg">
            <Save />
            Save settings
          </Button>
        </div>
      </SettingsForm>
    </section>
  );
}
