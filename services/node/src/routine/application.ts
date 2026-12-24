import type { RoutineTemplate } from "@maiaos/protocol";
import { Effect, Redacted } from "effect";

import type { ExecutorRegistry } from "../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  type SecretStoreService,
  triggerSecretRef,
} from "../secret-store/index.js";

import type { RoutineRequest, RoutineResult } from "./base/index.js";
import type { RoutineDatabaseOperations } from "./database-operations.js";

const OPERATOR_ACTOR_ID = "actor_local_user";

/** The trigger operations that need the Node's secret store: the one that keeps the secret, and the preview that leads to it. */
const needsSecretStore = (request: RoutineRequest): boolean =>
  request.method === "routine.trigger.create.preview" ||
  request.method === "routine.trigger.create.confirm";

/** Checked before any preview or record exists, so a Node that cannot keep a secret never mints a trigger. */
const requireSecretStore = (
  secrets: SecretStoreService | undefined,
  request: RoutineRequest,
): Effect.Effect<SecretStoreService | undefined, NodeRuntimeError> => {
  if (!needsSecretStore(request)) return Effect.succeed(secrets);
  if (secrets === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node has no secret store for trigger signing secrets.",
      ),
    );
  return request.method === "routine.trigger.create.confirm" &&
    Buffer.byteLength(request.parameters.signingSecret) > secrets.maximumBytes
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `The signing secret is over the ${String(secrets.maximumBytes)}-byte limit of this Node's secret store.`,
        ),
      )
    : Effect.succeed(secrets);
};

/**
 * Journals the trigger without its secret, then keeps the secret in the Node's
 * secret store. The trigger refuses every call until its secret exists, so a
 * stop between the two fails closed. A retry with the same command id replays
 * the record and keeps the secret if the first attempt stopped before it. A
 * secret already kept under the trigger stays: `put` never replaces.
 */
const confirmTriggerCreate = (
  database: RoutineDatabaseOperations,
  secrets: SecretStoreService,
  request: Extract<
    RoutineRequest,
    { method: "routine.trigger.create.confirm" }
  >,
) =>
  Effect.gen(function* () {
    const result = yield* database.executeRoutineRequest(
      OPERATOR_ACTOR_ID,
      request,
    );
    if (result.method === "routine.trigger.create.confirm")
      yield* secrets.put(
        triggerSecretRef(result.trigger.id),
        Redacted.make(request.parameters.signingSecret),
      );
    return result;
  });

/** What a routine request reaches: the routine store, the executors it validates against, the secret store for trigger secrets and the precheck reader. */
export type RoutineServices = {
  readonly database: RoutineDatabaseOperations;
  readonly executors?: Pick<ExecutorRegistry<unknown>, "runtime">;
  /** Absent on a Node with no contained script runner, which refuses a precheck. */
  /** The digest of the script files a precheck names, as the Project's Workspace holds them now. */
  readonly routinePrecheck?: {
    readonly digest: (input: {
      readonly command: readonly string[];
      readonly projectId: string;
    }) => Effect.Effect<string, NodeRuntimeError>;
  };
  readonly secrets?: SecretStoreService;
};

/**
 * A create with a precheck reads its script files in the Project's Workspace
 * first, at the preview and again at the confirmation, so a script that
 * changed between the two no longer matches the confirmed digest.
 */
const precheckRead = (
  precheck: RoutineServices["routinePrecheck"],
  request: RoutineRequest,
): Effect.Effect<{ readonly precheckDigest?: string }, NodeRuntimeError> => {
  if (
    request.method !== "routine.create.preview" &&
    request.method !== "routine.create.confirm"
  )
    return Effect.succeed({});
  const { precheck: script, template } = request.parameters;
  if (script === undefined) return Effect.succeed({});
  if (precheck === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node does not run routine prechecks: it has no contained script runner.",
      ),
    );
  return precheck
    .digest({ command: script.command, projectId: template.projectId })
    .pipe(Effect.map((precheckDigest) => ({ precheckDigest })));
};

/** A template whose executor this Node did not register fails with the registry's error. */
const requireTemplateRuntime = (
  { database, executors }: Pick<RoutineServices, "database" | "executors">,
  template: RoutineTemplate,
): Effect.Effect<void, NodeRuntimeError> =>
  executors === undefined
    ? Effect.void
    : Effect.flatMap(database.templateExecutor(template), (executor) =>
        executor === undefined ? Effect.void : executors.runtime(executor),
      );

/**
 * Every check a routine create runs, with no preview kept: the executor its
 * template runs on, then what the store checks. A routine whose Project is
 * still to create has no `template`; the check covers its schedule alone.
 */
export const checkRoutineCreate = (
  services: Pick<RoutineServices, "database" | "executors">,
  input: Parameters<RoutineDatabaseOperations["checkRoutineCreate"]>[0],
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.andThen(
    input.template === undefined
      ? Effect.void
      : requireTemplateRuntime(services, input.template),
    services.database.checkRoutineCreate(input),
  );

/**
 * Precondition: the transport authenticated the operator and the role gate
 * admitted the method. The store enforces the preview, the confirmation and
 * the compare-and-set. A preview whose template runs on an executor this Node
 * did not register fails with the registry's error before anyone confirms it.
 */
export const executeRoutineRequest = (
  { database, executors, routinePrecheck, secrets }: RoutineServices,
  request: RoutineRequest,
): Effect.Effect<RoutineResult, NodeRuntimeError> =>
  Effect.gen(function* () {
    const store = yield* requireSecretStore(secrets, request);
    const read = yield* precheckRead(routinePrecheck, request);
    if (request.method === "routine.create.preview")
      yield* requireTemplateRuntime(
        { database, executors },
        request.parameters.template,
      );
    return store !== undefined &&
      request.method === "routine.trigger.create.confirm"
      ? yield* confirmTriggerCreate(database, store, request)
      : yield* database.executeRoutineRequest(OPERATOR_ACTOR_ID, request, read);
  });
