import { Effect, Option, Semaphore, SubscriptionRef } from "effect";

import type { CockpitClient } from "../client/index.js";
import type { PortfolioIndex } from "../portfolio/index.js";

import { confirmAdoptions, previewAdoptions } from "./adoption.js";
import {
  initialState,
  type Onboarding,
  type OnboardingState,
  type Ref,
} from "./model.js";
import { register } from "./registration.js";
import { refreshAccounts, scan } from "./scan.js";

const setBusy = (ref: Ref, busy: boolean) =>
  SubscriptionRef.update(ref, (state): OnboardingState => ({ ...state, busy }));

/** Runs one step at a time and says whether this one ran. */
const makeGate = (ref: Ref) =>
  Effect.map(
    Semaphore.make(1),
    (gate) => (effect: Effect.Effect<void>) =>
      gate
        .withPermitsIfAvailable(1)(
          setBusy(ref, true).pipe(
            Effect.andThen(effect),
            Effect.ensuring(setBusy(ref, false)),
          ),
        )
        .pipe(Effect.map(Option.isSome)),
  );

/**
 * First-run onboarding over one Node: its accounts, the native sessions it
 * can find (metadata unless a person asks for titles), Projects for their
 * repositories, and adoption as a preview, then one native
 * confirmation per confirm request. One step runs at a time; a second
 * request while one runs does nothing and answers `false`.
 */
export const makeOnboarding = (
  client: CockpitClient,
): Effect.Effect<Onboarding> =>
  Effect.gen(function* () {
    const ref = yield* SubscriptionRef.make(initialState);
    const once = yield* makeGate(ref);
    return {
      changes: SubscriptionRef.changes(ref),
      confirmAdoptions: once(confirmAdoptions(client, ref)),
      current: SubscriptionRef.get(ref),
      previewAdoptions: (choices) =>
        once(previewAdoptions(client, ref, choices)),
      refreshAccounts: refreshAccounts(client, ref),
      register: (keys) => once(register(client, ref, keys)),
      scan: (includeContent) => once(scan(client, ref, includeContent)),
    };
  });

/** A first Session needs a Project the Node reports. */
export const firstSessionReady = (index: PortfolioIndex): boolean =>
  index.projects.size > 0;
