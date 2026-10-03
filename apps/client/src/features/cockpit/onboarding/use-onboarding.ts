import { useEffect, useMemo, useState } from "react";

import {
  type CockpitClient,
  makeOnboarding,
  type Onboarding,
  type OnboardingState,
} from "@maiaos/client-core/cockpit";
import { Effect, Stream } from "effect";

import { launchEffect, runEffectSync } from "../../../platform/runtime";

export type OnboardingControls = {
  readonly onboarding: Onboarding;
  /**
   * Starts a step; it keeps running if the view changes. `onRan` hears
   * whether the step ran, or found another one holding the gate.
   */
  readonly run: (
    step: (onboarding: Onboarding) => Effect.Effect<boolean>,
    onRan?: (ran: boolean) => void,
  ) => void;
  readonly state?: OnboardingState;
};

const launch = (
  step: Effect.Effect<boolean>,
  onRan?: (ran: boolean) => void,
) => {
  launchEffect(step, {
    onExit: (exit) => {
      if (exit._tag === "Success") onRan?.(exit.value);
    },
  });
};

/** The service's state, mirrored into React while it lives. */
const useOnboardingState = (onboarding?: Onboarding) => {
  const [state, setState] = useState<OnboardingState>();
  useEffect(
    () =>
      onboarding === undefined
        ? undefined
        : launchEffect(
            Stream.runForEach(onboarding.changes, (next) =>
              Effect.sync(() => {
                setState(next);
              }),
            ),
          ),
    [onboarding],
  );
  return state;
};

/**
 * One onboarding service for the cockpit's lifetime, mirrored into React.
 * Moving between pages keeps its state and lets a running step finish. A
 * client without a Node transport has none.
 */
export function useOnboarding(
  client?: CockpitClient,
): OnboardingControls | undefined {
  const onboarding = useMemo(
    () =>
      client === undefined ? undefined : runEffectSync(makeOnboarding(client)),
    [client],
  );
  const state = useOnboardingState(onboarding);
  return useMemo(
    () =>
      onboarding === undefined
        ? undefined
        : {
            onboarding,
            run: (step, onRan) => {
              launch(step(onboarding), onRan);
            },
            ...(state === undefined ? {} : { state }),
          },
    [onboarding, state],
  );
}
