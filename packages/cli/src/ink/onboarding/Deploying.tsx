import { Box, Text } from "ink";
import Spinner from "ink-spinner";
import type { ReactNode } from "react";
import type { DeployTask, OnboardingState, TaskStatus } from "../../onboarding-model.js";
import { Hint } from "../Layout.js";
import { color, glyph } from "../theme.js";

export function Deploying({ state }: { state: OnboardingState }): ReactNode {
  const active = state.deployTasks.find((task) => task.status === "running");
  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>Deploying</Text>
      <Text color={color.muted}>
        Each step runs in order. If anything fails, you'll see the error and can retry.
      </Text>

      <Box flexDirection="column">
        {state.deployTasks.map((task) => (
          <TaskRow key={task.id} task={task} />
        ))}
      </Box>

      <Text color={color.muted}>recent output</Text>
      <Box flexDirection="column" borderStyle="single" borderColor={color.muted} paddingX={1} minHeight={6}>
        {state.deployLogs.length === 0 ? (
          <Text color={color.faint}>{active ? "Waiting for output…" : "Starting…"}</Text>
        ) : (
          state.deployLogs.map((line, index) => (
            <Text key={`log-${index}`} color={color.muted}>{line}</Text>
          ))
        )}
      </Box>

      <Box gap={2}>
        <Hint keys="Ctrl+C" label="abort" />
      </Box>
    </Box>
  );
}

function TaskRow({ task }: { task: DeployTask }): ReactNode {
  return (
    <Box gap={1}>
      <TaskIcon status={task.status} />
      <Text bold={task.status !== "ok"}>{task.label.padEnd(28)}</Text>
      <Text color={task.status === "fail" ? color.danger : color.muted}>
        {task.detail ?? task.description}
      </Text>
    </Box>
  );
}

function TaskIcon({ status }: { status: TaskStatus }): ReactNode {
  switch (status) {
    case "ok":
      return <Text color={color.accent} bold>{glyph.check}</Text>;
    case "fail":
      return <Text color={color.danger} bold>{glyph.cross}</Text>;
    case "running":
      return <Text color={color.cyan}><Spinner type="dots" /></Text>;
    case "skipped":
      return <Text color={color.faint}>{glyph.bullet}</Text>;
    case "pending":
      return <Text color={color.faint}>{glyph.ring}</Text>;
  }
}
