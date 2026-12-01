import { render } from "ink";
import { OnboardingApp, type OnboardingExit } from "./App.js";
import type { InitOnboardingOptions } from "../../onboarding-model.js";

/**
 * Run the first-run onboarding wizard. Returns when the user reaches the
 * terminal (done/cancelled) phase; cli.ts decides whether to launch the
 * control room afterwards.
 */
export async function runOnboarding(dir: string, options: InitOnboardingOptions = {}): Promise<OnboardingExit> {
  let exit: OnboardingExit = { kind: "cancelled" };

  const instance = render(
    <OnboardingApp
      initialDir={dir}
      initialOptions={options}
      onExit={(next) => {
        exit = next;
      }}
    />,
    { exitOnCtrlC: true },
  );

  await instance.waitUntilExit();
  return exit;
}
