import { Box, Text, useInput } from "ink";
import { useState } from "react";
import type { ReactNode } from "react";
import type { OnboardingState } from "../../onboarding-model.js";
import { Button, Callout, Hint } from "../Layout.js";
import { color, glyph } from "../theme.js";
import type { Actions } from "./App.js";

export function Done({ state, actions }: { state: OnboardingState; actions: Actions }): ReactNode {
  const result = state.result ?? {
    appUrl: state.draft.appUrl,
    adminUrl: `${state.draft.appUrl.replace(/\/+$/, "")}/admin`,
    claimUrl: null,
  };
  const [focus, setFocus] = useState(0);

  useInput((_input, key) => {
    if (key.tab || key.rightArrow || key.downArrow || key.leftArrow || key.upArrow) {
      setFocus((f) => (f + 1) % 2);
      return;
    }
    if (key.return) {
      if (focus === 0) actions.finish();
      else actions.cancel();
    }
  });

  return (
    <Box flexDirection="column" gap={1}>
      <Text bold color={color.accent}>Beacon is live</Text>
      <Callout tone="success" title="Deploy complete">
        Your stack is up and healthy. Claim the first admin account below.
      </Callout>

      <Box flexDirection="column" borderStyle="single" borderColor={color.muted} paddingX={1}>
        <KV label="App" value={result.appUrl} />
        {result.claimUrl ? <KV label="Claim admin" value={result.claimUrl} /> : null}
        <KV label="Admin" value={result.adminUrl} />
        <KV label="Directory" value={state.draft.dir} />
        <KV label="Data" value={`${state.draft.dir}/data`} />
        <KV label="Backups" value={`${state.draft.dir}/backups`} />
      </Box>

      <Text bold>Next steps</Text>
      {result.claimUrl ? (
        <Bullet>{`Open the one-time claim link above and create your admin account.`}</Bullet>
      ) : (
        <Bullet>{`Run beacon logs admin-rpc --dir ${state.draft.dir} and open the latest /claim?token=... URL.`}</Bullet>
      )}
      <Bullet>Invite players from /admin/invites, or list on Atlas and set Join policy to Open for public joining.</Bullet>
      <Bullet>Enter to jump into the control room.</Bullet>

      <Box gap={1}>
        <Button label={`Open control room ${glyph.arrowRight}`} selected={focus === 0} tone="primary" />
        <Button label="Quit" selected={focus === 1} />
      </Box>

      <Box gap={2}>
        <Hint keys="Tab" label="move" />
        <Hint keys="Enter" label="activate" />
      </Box>
    </Box>
  );
}

function KV({ label, value }: { label: string; value: string }): ReactNode {
  return (
    <Box gap={1}>
      <Text color={color.muted}>{label.padEnd(12)}</Text>
      <Text color={color.cyan}>{value}</Text>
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
