import { Box, Text, useInput } from "ink";
import Spinner from "ink-spinner";
import { useState } from "react";
import type { ReactNode } from "react";
import {
  preflightPassed,
  preflightRunning,
  type OnboardingState,
  type PreflightCheck,
} from "../../onboarding-model.js";
import { Button, Callout, Hint } from "../Layout.js";
import { color, glyph } from "../theme.js";
import type { Actions } from "./App.js";

export function Preflight({ state, actions }: { state: OnboardingState; actions: Actions }): ReactNode {
  const blocking = !preflightPassed(state);
  const probing = preflightRunning(state);
  // 0 = Continue, 1 = Re-check, 2 = Quit. Continue is focused first so Enter
  // works the moment checks pass.
  const [focus, setFocus] = useState(0);

  useInput((input, key) => {
    if (key.tab && key.shift) {
      setFocus((f) => (f + 2) % 3);
      return;
    }
    if (key.tab || key.rightArrow) {
      setFocus((f) => (f + 1) % 3);
      return;
    }
    if (key.leftArrow) {
      setFocus((f) => (f + 2) % 3);
      return;
    }
    if (key.return) {
      if (focus === 0) actions.advance();
      else if (focus === 1) actions.preflightRetry();
      else actions.cancel();
      return;
    }
    if (input === "r") actions.preflightRetry();
  });

  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>Let's get your beacon online</Text>
      <Text color={color.muted}>
        Beacon hosts one Minecraft server with a dashboard, allowlist, and backups.
        In a few minutes you'll have a running stack, a public URL, and an admin account.
      </Text>

      <Box flexDirection="column" borderStyle="single" borderColor={color.muted} paddingX={1}>
        <Box gap={1}>
          <Text color={color.muted}>Project directory</Text>
          <Text color={color.cyan}>{state.draft.dir}</Text>
        </Box>
        <Text color={color.faint}>You can change this in a moment.</Text>
      </Box>

      <Text bold>Checking your machine</Text>
      <Text color={color.muted}>Beacon needs Docker Engine, Compose v2, and a writable directory.</Text>

      <Box flexDirection="column">
        {state.preflightChecks.map((check) => (
          <CheckRow key={check.id} check={check} />
        ))}
      </Box>

      {blocking && !probing && (
        <Callout tone="warning" title="Preflight blocked">
          Fix the failing checks above, then re-run preflight.
        </Callout>
      )}

      <Box gap={1}>
        <Button label={blocking ? "Continue (blocked)" : `Continue ${glyph.arrowRight}`} selected={focus === 0} tone={blocking ? "default" : "primary"} />
        <Button label={probing ? "Checking…" : "Re-check"} selected={focus === 1} />
        <Button label="Quit" selected={focus === 2} />
      </Box>

      <Box gap={2}>
        <Hint keys="Tab" label="move" />
        <Hint keys="Enter" label="activate" />
        <Hint keys="r" label="re-check" />
        <Hint keys="Esc" label="quit" />
      </Box>
    </Box>
  );
}

function CheckRow({ check }: { check: PreflightCheck }): ReactNode {
  return (
    <Box gap={1}>
      <CheckIcon status={check.status} />
      <Text>{check.label.padEnd(22)}</Text>
      <Text color={check.status === "fail" ? color.danger : color.muted}>
        {check.detail ?? check.hint}
      </Text>
    </Box>
  );
}

function CheckIcon({ status }: { status: PreflightCheck["status"] }): ReactNode {
  switch (status) {
    case "ok":
      return <Text color={color.accent} bold>{glyph.check}</Text>;
    case "fail":
      return <Text color={color.danger} bold>{glyph.cross}</Text>;
    case "running":
      return <Text color={color.cyan}><Spinner type="dots" /></Text>;
    case "pending":
      return <Text color={color.faint}>{glyph.ring}</Text>;
  }
}
