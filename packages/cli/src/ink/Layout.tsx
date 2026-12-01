import { Box, Text } from "ink";
import type { ReactNode } from "react";
import {
  onboardingPhases,
  type OnboardingPhase,
} from "../onboarding-model.js";
import { color, glyph } from "./theme.js";

const STEP_LABELS: Record<OnboardingPhase, string> = {
  preflight: "Preflight",
  mode: "Mode",
  essentials: "Details",
  review: "Review",
  deploying: "Deploy",
  done: "Done",
  failed: "Deploy",
};

const HEADER_HINTS: Record<OnboardingPhase, string> = {
  preflight: "wait for checks, then Enter to continue",
  mode: "↑↓ to choose, Enter to confirm",
  essentials: "Tab between fields, Enter on Continue",
  review: "Enter to deploy, Esc to edit",
  deploying: "this takes 1–3 minutes",
  done: "Enter to open control room",
  failed: "R retry · E edit config · Q quit",
};

export function Header({ phase }: { phase: OnboardingPhase }): ReactNode {
  return (
    <Box justifyContent="space-between" paddingX={2} paddingY={0} borderStyle="round" borderColor={color.muted}>
      <Box gap={1}>
        <Text color={color.accent} bold>{glyph.beacon}</Text>
        <Text color={color.fg} bold>Beacon</Text>
        <Text color={color.faint}>{glyph.chevron}</Text>
        <Text color={color.muted}>first-run setup</Text>
      </Box>
      <Text color={color.muted}>{HEADER_HINTS[phase]}</Text>
    </Box>
  );
}

export function StepRail({ phase }: { phase: OnboardingPhase }): ReactNode {
  const visible = onboardingPhases;
  const failed = phase === "failed";
  const activeIndex = visible.indexOf(failed ? "deploying" : phase);
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={color.muted} paddingX={1} width={20}>
      <Text color={color.muted}>steps</Text>
      <Text color={color.muted}>{"─".repeat(16)}</Text>
      {visible.map((step, index) => (
        <StepRow
          key={step}
          label={STEP_LABELS[step]}
          index={index}
          activeIndex={activeIndex}
          failed={failed && step === "deploying"}
        />
      ))}
    </Box>
  );
}

function StepRow({
  label,
  index,
  activeIndex,
  failed,
}: {
  label: string;
  index: number;
  activeIndex: number;
  failed: boolean;
}): ReactNode {
  const done = index < activeIndex;
  const current = index === activeIndex;
  let marker: string = glyph.ring;
  let textColor: string = color.muted;
  if (failed && current) {
    marker = glyph.cross;
    textColor = color.danger;
  } else if (done) {
    marker = glyph.check;
    textColor = color.accent;
  } else if (current) {
    marker = glyph.dot;
    textColor = color.accent;
  } else {
    textColor = color.faint;
  }
  return (
    <Box gap={1}>
      <Text color={textColor}>{marker}</Text>
      <Text bold={current} color={current ? color.fg : textColor}>{label}</Text>
    </Box>
  );
}

export function HintBar({ hints }: { hints: ReadonlyArray<readonly [string, string]> }): ReactNode {
  return (
    <Box gap={2} paddingX={1}>
      {hints.map(([keys, label]) => (
        <Box key={keys} gap={1}>
          <Text color={color.accent} bold>{keys}</Text>
          <Text color={color.muted}>{label}</Text>
        </Box>
      ))}
    </Box>
  );
}

export function Hint({ keys, label }: { keys: string; label: string }): ReactNode {
  return (
    <Box gap={1}>
      <Text color={color.accent} bold>{keys}</Text>
      <Text color={color.muted}>{label}</Text>
    </Box>
  );
}

export function Callout({
  tone,
  title,
  children,
}: {
  tone: "info" | "warning" | "error" | "success";
  title?: string;
  children: ReactNode;
}): ReactNode {
  const borderColor =
    tone === "error" ? color.danger : tone === "warning" ? color.gold : tone === "success" ? color.accent : color.cyan;
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={borderColor} paddingX={1}>
      {title != null && <Text bold color={borderColor}>{title}</Text>}
      <Text>{children}</Text>
    </Box>
  );
}

export function Button({
  label,
  selected,
  tone = "default",
}: {
  label: string;
  selected: boolean;
  tone?: "default" | "primary" | "success" | "danger";
}): ReactNode {
  const toneColor =
    tone === "primary" ? color.accent : tone === "success" ? color.accent : tone === "danger" ? color.danger : color.fg;
  if (selected) {
    return (
      <Box paddingX={1}>
        <Text inverse color={toneColor} bold>
          {` ${label} `}
        </Text>
      </Box>
    );
  }
  return (
    <Box paddingX={1}>
      <Text color={color.muted}>{` ${label} `}</Text>
    </Box>
  );
}
