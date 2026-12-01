import { Box, useApp, useInput } from "ink";
import { useEffect, useReducer, useRef } from "react";
import type { ReactNode } from "react";
import {
  advance,
  editField,
  finishDeploy,
  goBack,
  initialOnboardingState,
  resetPreflight,
  retryDeploy,
  setConflicts,
  setMode,
  toggleAdvanced,
  type OnboardingState,
  type InitOnboardingOptions,
} from "../../onboarding-model.js";
import { listConflicts, runDeploy, runPreflight } from "../../onboarding-effects.js";
import type { SetupFieldId } from "../../setup-model.js";
import type { IngressMode } from "../../env.js";
import { Header, StepRail } from "../Layout.js";
import { Preflight } from "./Preflight.js";
import { Mode } from "./Mode.js";
import { Essentials } from "./Essentials.js";
import { Review } from "./Review.js";
import { Deploying } from "./Deploying.js";
import { Done } from "./Done.js";
import { Failed } from "./Failed.js";

export type OnboardingExit =
  | { kind: "completed"; dir: string }
  | { kind: "cancelled" };

export type Actions = {
  advance: () => void;
  back: () => void;
  editField: (field: SetupFieldId, value: string) => void;
  selectMode: (mode: IngressMode) => void;
  toggleAdvanced: () => void;
  toggleReveal: () => void;
  preflightRetry: () => void;
  deployRetry: () => void;
  cancel: () => void;
  finish: () => void;
};

type Action = { kind: "patch"; updater: (state: OnboardingState) => OnboardingState };

function reducer(state: OnboardingState, action: Action): OnboardingState {
  switch (action.kind) {
    case "patch":
      return action.updater(state);
  }
}

export type AppProps = {
  initialDir: string;
  initialOptions?: InitOnboardingOptions;
  onExit: (exit: OnboardingExit) => void;
};

export function OnboardingApp({ initialDir, initialOptions = {}, onExit }: AppProps): ReactNode {
  const [state, dispatch] = useReducer(reducer, undefined, () =>
    initialOnboardingState({ ...initialOptions, dir: initialDir }),
  );
  const stateRef = useRef(state);
  stateRef.current = state;
  const { exit } = useApp();

  const patch = (updater: (state: OnboardingState) => OnboardingState) =>
    dispatch({ kind: "patch", updater });

  const actions: Actions = {
    advance: () => patch((s) => advance(s).state),
    back: () => patch((s) => goBack(s)),
    editField: (field, value) => patch((s) => editField(s, field, value)),
    selectMode: (mode) => patch((s) => setMode(s, mode)),
    toggleAdvanced: () => patch((s) => toggleAdvanced(s)),
    toggleReveal: () => patch((s) => ({ ...s, revealSecret: !s.revealSecret })),
    preflightRetry: () => patch((s) => resetPreflight(s)),
    deployRetry: () => patch((s) => retryDeploy(s)),
    cancel: () => {
      onExit({ kind: "cancelled" });
      exit();
    },
    finish: () => {
      onExit({ kind: "completed", dir: stateRef.current.draft.dir });
      exit();
    },
  };

  const preflightAttemptRan = useRef(-1);
  const deployAttemptRan = useRef(-1);
  const conflictsScanFor = useRef<{ phase: string; dir: string } | null>(null);

  useEffect(() => {
    if (state.phase === "preflight" && state.preflightAttempt !== preflightAttemptRan.current) {
      preflightAttemptRan.current = state.preflightAttempt;
      void runPreflight(patch);
    }
  }, [state.phase, state.preflightAttempt]);

  useEffect(() => {
    if (state.phase === "review") {
      const prev = conflictsScanFor.current;
      if (prev == null || prev.dir !== state.draft.dir) {
        conflictsScanFor.current = { phase: "review", dir: state.draft.dir };
        void listConflicts(state.draft.dir).then((conflicts) =>
          patch((s) => (s.phase === "review" ? setConflicts(s, conflicts) : s)),
        );
      }
    } else if (state.phase !== "deploying" && state.phase !== "failed") {
      conflictsScanFor.current = null;
    }
  }, [state.phase, state.draft.dir]);

  useEffect(() => {
    if (state.phase === "deploying" && state.deployAttempt !== deployAttemptRan.current) {
      deployAttemptRan.current = state.deployAttempt;
      // runDeploy marks each step's failure itself, but guard the floating
      // promise so an unexpected throw surfaces as a failed deploy instead of
      // an unhandled rejection that leaves the UI stuck on "deploying".
      void runDeploy(patch, () => stateRef.current).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        patch((s) =>
          s.phase === "deploying"
            ? finishDeploy(s, false, { appUrl: s.draft.appUrl, adminUrl: "", claimUrl: null }, message)
            : s,
        );
      });
    }
  }, [state.phase, state.deployAttempt]);

  // Esc is the only globally-bound key — every other input is owned by the
  // active phase's view so it can't be intercepted by an unrelated handler.
  useInput((_input, key) => {
    if (key.escape) {
      const phase = stateRef.current.phase;
      if (phase === "preflight" || phase === "done") {
        actions.cancel();
        return;
      }
      if (phase === "deploying") return;
      actions.back();
    }
  });

  return (
    <Box flexDirection="column" gap={1} paddingX={1} paddingY={0}>
      <Header phase={state.phase} />
      <Box gap={1}>
        <StepRail phase={state.phase} />
        <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1} flexGrow={1}>
          <PhaseBody state={state} actions={actions} />
        </Box>
      </Box>
    </Box>
  );
}

function PhaseBody({
  state,
  actions,
}: {
  state: OnboardingState;
  actions: Actions;
}): ReactNode {
  switch (state.phase) {
    case "preflight":
      return <Preflight state={state} actions={actions} />;
    case "mode":
      return <Mode state={state} actions={actions} />;
    case "essentials":
      return <Essentials state={state} actions={actions} />;
    case "review":
      return <Review state={state} actions={actions} />;
    case "deploying":
      return <Deploying state={state} />;
    case "done":
      return <Done state={state} actions={actions} />;
    case "failed":
      return <Failed state={state} actions={actions} />;
  }
}
