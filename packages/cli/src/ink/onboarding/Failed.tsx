import { Box, Text, useInput } from "ink";
import { useState } from "react";
import type { ReactNode } from "react";
import type { OnboardingState } from "../../onboarding-model.js";
import { Button, Callout, Hint } from "../Layout.js";
import { color, glyph } from "../theme.js";
import type { Actions } from "./App.js";

export function Failed({ state, actions }: { state: OnboardingState; actions: Actions }): ReactNode {
  const failedTask = state.deployTasks.find((task) => task.status === "fail");
  const [focus, setFocus] = useState(0);

  useInput((input, key) => {
    if (key.tab && key.shift) {
      setFocus((f) => (f - 1 + 3) % 3);
      return;
    }
    if (key.tab || key.rightArrow || key.downArrow) {
      setFocus((f) => (f + 1) % 3);
      return;
    }
    if (key.leftArrow || key.upArrow) {
      setFocus((f) => (f - 1 + 3) % 3);
      return;
    }
    if (key.return) {
      if (focus === 0) actions.deployRetry();
      else if (focus === 1) actions.back();
      else actions.cancel();
      return;
    }
    if (input === "r" || input === "R") actions.deployRetry();
    if (input === "e" || input === "E") actions.back();
    if (input === "q" || input === "Q") actions.cancel();
  });

  return (
    <Box flexDirection="column" gap={1}>
      <Text bold color={color.danger}>Deploy did not finish</Text>
      <Callout tone="error" title={failedTask ? `Failed at: ${failedTask.label}` : "Deployment failed"}>
        {state.failure ?? "Something went wrong during deployment."}
      </Callout>

      {failedTask && failedTask.lines.length > 0 && (
        <>
          <Text color={color.muted}>failure output and automatic diagnostics</Text>
          <Box flexDirection="column" borderStyle="single" borderColor={color.muted} paddingX={1}>
            {failedTask.lines.slice(-24).map((line, index) => (
              <Text key={`fail-${index}`} color={color.muted}>{line}</Text>
            ))}
          </Box>
        </>
      )}

      <Text bold>What to try</Text>
      <Bullet>Review the captured service logs above before retrying.</Bullet>
      <Bullet>Edit config: go back to fix the URL, auth key, or domain.</Bullet>
      <Bullet>Quit: investigate manually with beacon status / beacon logs.</Bullet>

      <Box gap={1}>
        <Button label="[R] Retry deploy" selected={focus === 0} tone="primary" />
        <Button label={`${glyph.chevron} [E] Edit config`} selected={focus === 1} />
        <Button label="[Q] Quit" selected={focus === 2} />
      </Box>

      <Box gap={2}>
        <Hint keys="Tab/↑↓" label="move" />
        <Hint keys="Enter" label="activate" />
        <Hint keys="R/E/Q" label="shortcut" />
      </Box>
    </Box>
  );
}

function Bullet({ children }: { children: ReactNode }): ReactNode {
  return (
    <Box gap={1}>
      <Text color={color.accent}>{glyph.bullet}</Text>
      <Text>{children}</Text>
    </Box>
  );
}
