import { Effect, Option, SubscriptionRef } from "effect";

import { nextCompactId } from "../../id-generator/index.js";
import {
  type CockpitClient,
  type CockpitError,
  mutate,
} from "../client/index.js";

import {
  MAX_REGISTRATION_BATCH,
  type OnboardingState,
  type Ref,
  type Registration,
  shownProjects,
} from "./model.js";
import { rescan } from "./scan.js";

const setRegistration = (ref: Ref, next: Registration) =>
  SubscriptionRef.update(ref, (state): OnboardingState => ({
    ...state,
    registrations: state.registrations.map((item) =>
      item.key === next.key ? next : item,
    ),
  }));

/** Without a Node answer the registration may have committed. */
const registrationFailed = (
  item: Registration,
  error: CockpitError,
): Registration => ({
  ...item,
  error,
  stage:
    error.reason === "outcome_unknown" || error.reason === "offline"
      ? "unknown"
      : "failed",
});

const registerOne = (client: CockpitClient, ref: Ref, item: Registration) =>
  Effect.gen(function* () {
    const outcome = yield* mutate("project.register", (options) =>
      client.registerProject(
        {
          commandId: item.commandId,
          expectedRevision: "0",
          name: item.name,
          rootPath: item.path,
        },
        options,
      ),
    ).pipe(
      Effect.match({
        onFailure: (error) => registrationFailed(item, error),
        onSuccess: (result): Registration => ({
          ...item,
          projectId: result.project.id,
          receiptId: result.receipt.receiptId,
          stage: "registered",
        }),
      }),
    );
    yield* setRegistration(ref, outcome);
  });

/** Unregistered repository groups on screen that the person chose, bounded. */
const registrable = (state: OnboardingState, wanted: ReadonlySet<string>) =>
  shownProjects(state)
    .filter(
      (project) =>
        wanted.has(project.key) &&
        project.kind === "repository" &&
        project.registeredProjectId === undefined &&
        project.path !== undefined,
    )
    .slice(0, MAX_REGISTRATION_BATCH);

/** A new registration, or the uncertain one again with its command ID. */
const registrationsFor = (state: OnboardingState, keys: readonly string[]) => {
  const uncertain = new Map(
    state.registrations
      .filter((item) => item.stage === "unknown")
      .map((item) => [item.key, item.commandId] as const),
  );
  return Effect.forEach(registrable(state, new Set(keys)), (project) =>
    Effect.map(
      Option.match(Option.fromUndefinedOr(uncertain.get(project.key)), {
        onNone: () => nextCompactId("command"),
        onSome: Effect.succeed,
      }),
      (commandId): Registration => ({
        commandId,
        key: project.key,
        name: project.name,
        path: project.path ?? "",
        stage: "sending",
      }),
    ),
  );
};

/** Registers the unregistered repository groups on screen and skips the rest. */
export const register = (
  client: CockpitClient,
  ref: Ref,
  keys: readonly string[],
) =>
  Effect.gen(function* () {
    const items = yield* registrationsFor(
      yield* SubscriptionRef.get(ref),
      keys,
    );
    if (items.length === 0) return;
    yield* SubscriptionRef.update(ref, (state): OnboardingState => ({
      ...state,
      registrations: items,
    }));
    yield* Effect.forEach(items, (item) => registerOne(client, ref, item), {
      discard: true,
    });
    yield* rescan(client, ref);
  });
