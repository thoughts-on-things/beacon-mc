import { Box, Text, useInput } from "ink";
import { useState } from "react";
import type { ReactNode } from "react";
import { summarySections, type OnboardingState } from "../../onboarding-model.js";
import { domainFromUrl } from "../../env.js";
import { setupHasErrors, validateSetup } from "../../setup-model.js";
import { Button, Callout, Hint } from "../Layout.js";
import { color, glyph } from "../theme.js";
import type { Actions } from "./App.js";

export function Review({ state, actions }: { state: OnboardingState; actions: Actions }): ReactNode {
  const blockedByConflicts = state.conflicts.length > 0;
  const blockedByValidation = setupHasErrors(validateSetup(state.draft));
  const blocked = blockedByConflicts || blockedByValidation;
  const [focus, setFocus] = useState(1); // start on Deploy

  useInput((_input, key) => {
    if (key.tab || key.rightArrow || key.downArrow) {
      setFocus((f) => (f + 1) % 2);
      return;
    }
    if (key.leftArrow || key.upArrow || (key.tab && key.shift)) {
      setFocus((f) => (f + 1) % 2);
      return;
    }
    if (key.return) {
      if (focus === 0) actions.back();
      else actions.advance();
    }
  });

  const sections = summarySections(state.draft);
  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>Ready to deploy</Text>
      <Text color={color.muted}>
        Look it over. Beacon will generate service secrets, write deploy files, and bring the stack up.
        Enter on Deploy when you're happy, or Esc to step back.
      </Text>

      <Box flexDirection="column" borderStyle="single" borderColor={color.muted} paddingX={1}>
        {sections.map((section, sectionIndex) => (
          <Box key={section.title} flexDirection="column" paddingTop={sectionIndex === 0 ? 0 : 1}>
            <Text color={color.accent} bold>{section.title}</Text>
            {section.rows.map(([label, value]) => (
              <Box key={`${section.title}-${label}`} gap={1}>
                <Text color={color.muted}>{label.padEnd(14)}</Text>
                <Text>{value}</Text>
              </Box>
            ))}
          </Box>
        ))}
      </Box>

      {blockedByConflicts ? (
        <Callout tone="error" title="Directory not empty">
          {`${state.conflicts.join(", ")} already exist in this directory. Beacon will not overwrite them — pick another directory or remove the files first.`}
        </Callout>
      ) : (
        <Callout tone="info">
          {state.draft.ingressMode === "custom"
            ? `Caddy will request a Let's Encrypt certificate for ${domainFromUrl(state.draft.appUrl) || "your domain"}. Open ports 80 and 443.`
            : state.draft.ingressMode === "local"
              ? "The dashboard will be published on this machine at http://localhost:3000. No Tailscale, domain, or TLS — players still reach Minecraft on the host port."
              : "Tailscale will join your tailnet and expose the dashboard. No DNS or TLS setup needed."}
        </Callout>
      )}

      {state.message.length > 0 && <Callout tone="warning">{state.message}</Callout>}

      <Box gap={1}>
        <Button label={`${glyph.chevron} Back`} selected={focus === 0} />
        <Button
          label={blocked ? "Resolve issues above" : `${glyph.check} Deploy beacon`}
          selected={focus === 1}
          tone={blocked ? "default" : "success"}
        />
      </Box>

      <Box gap={2}>
        <Hint keys="Tab/↑↓" label="move" />
        <Hint keys="Enter" label="activate" />
        <Hint keys="Esc" label="back" />
      </Box>
    </Box>
  );
}
