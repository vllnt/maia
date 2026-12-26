import { Effect, Semaphore } from "effect";

import {
  executeRoutineRequest,
  makeRoutineDatabaseOperations,
  type RoutineDatabaseOperations,
  type RoutineRequest,
} from "../../routine/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";
import { makeMemorySecretStore } from "../access/index.js";
import { makeSessionTestDatabase } from "../database/index.js";

// A routine with a signed trigger over an in-memory Node database and secret
// store, shared by the ingress, route and wiring tests.

const actorId = "actor_local_user";
/** The signing secret that every fixture trigger confirms with. */
export const signingSecret = "Zq7-signing-secret-for-trigger-calls-0123";

const createRoutine = (operations: RoutineDatabaseOperations) =>
  Effect.gen(function* () {
    const base = {
      commandId: "command_routine",
      name: "Issue triage",
      schedule: { expression: "15 10 * * *", timezone: "UTC" },
      template: {
        executor: "claude-code",
        projectId: "project_01",
        prompt: "Triage the issue.",
      },
    } as const;
    const previewed = yield* operations.executeRoutineRequest(actorId, {
      method: "routine.create.preview",
      parameters: base,
    });
    if (previewed.method !== "routine.create.preview") throw new Error("p");
    const created = yield* operations.executeRoutineRequest(actorId, {
      method: "routine.create.confirm",
      parameters: {
        ...base,
        inputDigest: previewed.inputDigest,
        proof: previewed.proof,
      },
    });
    if (created.method !== "routine.create.confirm") throw new Error("c");
    return created.routine;
  });

export type TriggerOptions = {
  readonly filters?: readonly {
    readonly equals: string;
    readonly path: string;
  }[];
  readonly ratePerMinute?: number;
  /** Journals the trigger without storing its secret, as a stop between the two would. */
  readonly withoutSecret?: boolean;
};

type TriggerSetup = {
  readonly operations: RoutineDatabaseOperations;
  readonly options: TriggerOptions;
  readonly routineId: string;
  readonly secrets: SecretStoreService;
};

const intentOf = (routineId: string, options: TriggerOptions) => ({
  commandId: "command_trigger",
  filters: options.filters ?? [],
  ratePerMinute: options.ratePerMinute ?? 6,
  routineId,
});

const confirmationOf = (
  intent: ReturnType<typeof intentOf>,
  previewed: { readonly inputDigest: string; readonly proof: string },
): RoutineRequest => ({
  method: "routine.trigger.create.confirm",
  parameters: {
    ...intent,
    inputDigest: previewed.inputDigest,
    proof: previewed.proof,
    signingSecret,
  },
});

const createTrigger = ({
  operations,
  options,
  routineId,
  secrets,
}: TriggerSetup) =>
  Effect.gen(function* () {
    const intent = intentOf(routineId, options);
    const execute = (request: RoutineRequest) =>
      executeRoutineRequest({ database: operations, secrets }, request);
    const previewed = yield* execute({
      method: "routine.trigger.create.preview",
      parameters: intent,
    });
    if (previewed.method !== "routine.trigger.create.preview")
      throw new Error("p");
    const confirmation = confirmationOf(intent, previewed);
    const created = yield* options.withoutSecret === true
      ? operations.executeRoutineRequest(actorId, confirmation)
      : execute(confirmation);
    if (created.method !== "routine.trigger.create.confirm")
      throw new Error("c");
    return created.trigger;
  });

/** Wraps a store so that a test can count how often a call read a secret. */
const countSecretReads = (store: SecretStoreService) => {
  const reads = { count: 0 };
  const secrets: SecretStoreService = {
    ...store,
    get: (ref) => {
      reads.count += 1;
      return store.get(ref);
    },
  };
  return { reads, secrets };
};

/** Builds the fixture; a test that needs a fixed clock sets it first. */
export const makeTriggerFixture = (options: TriggerOptions = {}) =>
  Effect.gen(function* () {
    const database = makeSessionTestDatabase();
    const operations = makeRoutineDatabaseOperations(
      database,
      yield* Semaphore.make(1),
    );
    const { reads, secrets } = countSecretReads(makeMemorySecretStore());
    const routine = yield* createRoutine(operations);
    const trigger = yield* createTrigger({
      operations,
      options,
      routineId: routine.id,
      secrets,
    });
    return {
      database,
      ingress: { operations, secrets },
      operations,
      reads,
      routine,
      secrets,
      trigger,
    };
  });
