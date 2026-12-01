import { Box, Text, useInput } from "ink";
import { useState } from "react";
import type { ReactNode } from "react";
import type { OnboardingState } from "../../onboarding-model.js";
import type { IngressMode } from "../../env.js";
import { Button, Callout, Hint } from "../Layout.js";
import { color, glyph } from "../theme.js";
import type { Actions } from "./App.js";

type ModeInfo = {
  value: IngressMode;
  title: string;
  tagline: string;
  recommended: boolean;
  bullets: readonly string[];
};

const MODES: readonly ModeInfo[] = [
  {
    value: "tailscale",
    title: "Tailscale",
    tagline: "Private mesh, zero networking setup.",
    recommended: true,
    bullets: [
      "No DNS or TLS to configure",
      "Bring your own Tailscale auth key",
      "Great for self-hosted / friends servers",
    ],
  },
  {
    value: "custom",
    title: "Custom domain",
    tagline: "Your own domain with public HTTPS.",
    recommended: false,
    bullets: [
      "Point e.g. mc.example.com at this host",
      "Caddy issues a Let's Encrypt cert",
      "Inbound TCP 80 + 443 must be open",
    ],
  },
  {
    value: "local",
    title: "Local",
    tagline: "Run it on this machine only.",
    recommended: false,
    bullets: [
      "Dashboard at http://localhost:3000",
      "No Tailscale, domain, or TLS",
      "macOS / Windows / Linux + Docker",
    ],
  },
];

export function Mode({ state, actions }: { state: OnboardingState; actions: Actions }): ReactNode {
  // The mode cards + two action buttons share one focus index. Arrow keys
  // navigate cards; Tab walks every control left-to-right.
  const [focus, setFocus] = useState(0);
  const slots = MODES.length + 2; // cards + Back + Continue
  const continueIndex = slots - 1;
  const backIndex = slots - 2;

  useInput((_input, key) => {
    if (key.tab && key.shift) {
      setFocus((f) => (f - 1 + slots) % slots);
      return;
    }
    if (key.tab) {
      setFocus((f) => (f + 1) % slots);
      return;
    }
    if (key.upArrow || key.leftArrow) {
      setFocus((f) => (f - 1 + slots) % slots);
      return;
    }
    if (key.downArrow || key.rightArrow) {
      setFocus((f) => (f + 1) % slots);
      return;
    }
    if (key.return) {
      if (focus < MODES.length) {
        const picked = MODES[focus];
        if (picked) {
          actions.selectMode(picked.value);
          // Selecting a card jumps straight to Continue — saves a Tab.
          setFocus(continueIndex);
        }
        return;
      }
      if (focus === backIndex) actions.back();
      else if (focus === continueIndex) actions.advance();
    }
  });

  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>How will players reach the dashboard?</Text>
      <Text color={color.muted}>
        Use ↑↓ to move between cards, Enter to select. Tab walks through Back / Continue.
      </Text>

      <Box gap={1}>
        {MODES.map((mode, index) => (
          <ModeCard
            key={mode.value}
            mode={mode}
            active={state.draft.ingressMode === mode.value}
            focused={focus === index}
          />
        ))}
      </Box>

      {state.message.length > 0 && <Callout tone="warning">{state.message}</Callout>}

      <Box gap={1}>
        <Button label={`${glyph.chevron} Back`} selected={focus === backIndex} />
        <Button label={`Continue ${glyph.arrowRight}`} selected={focus === continueIndex} tone="primary" />
      </Box>

      <Box gap={2}>
        <Hint keys="↑↓" label="choose mode" />
        <Hint keys="Tab" label="move" />
        <Hint keys="Enter" label="select/continue" />
        <Hint keys="Esc" label="back" />
      </Box>
    </Box>
  );
}

function ModeCard({
  mode,
  active,
  focused,
}: {
  mode: ModeInfo;
  active: boolean;
  focused: boolean;
}): ReactNode {
  return (
    <Box
      flexDirection="column"
      borderStyle={focused ? "double" : "round"}
      borderColor={focused ? color.accent : active ? color.accent : color.muted}
      paddingX={1}
      flexGrow={1}
      gap={0}
    >
      <Box gap={1} justifyContent="space-between">
        <Box gap={1}>
          <Text color={active ? color.accent : color.faint} bold={active}>
            {active ? glyph.check : glyph.ring}
          </Text>
          <Text bold>{mode.title}</Text>
        </Box>
        {mode.recommended && (
          <Box paddingX={1}>
            <Text color={color.accent} bold>recommended</Text>
          </Box>
        )}
      </Box>
      <Text color={color.muted}>{mode.tagline}</Text>
      <Text color={color.faint}>{"─".repeat(28)}</Text>
      {mode.bullets.map((bullet) => (
        <Box key={bullet} gap={1}>
          <Text color={active ? color.accent : color.faint}>{glyph.bullet}</Text>
          <Text>{bullet}</Text>
        </Box>
      ))}
    </Box>
  );
}
