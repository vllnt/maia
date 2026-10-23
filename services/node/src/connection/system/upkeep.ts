import {
  type ConnectionExecutor,
  type ConnectionUpkeepConfirmParameters,
  type ConnectionUpkeepConfirmResult,
  connectionUpkeepConfirmResultSchema,
  type ConnectionUpkeepPreviewParameters,
  type ConnectionUpkeepPreviewResult,
  connectionUpkeepPreviewResultSchema,
  type ConnectionUpkeepRefreshResult,
  connectionUpkeepRefreshResultSchema,
} from "@maiaos/protocol";
import { Effect, Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { PersistedCommandResult } from "../../storage/journal/index.js";

import type { Availability } from "./availability.js";
import { parsed, type SystemSetupServices } from "./setup.js";
import { upkeepDigest } from "./upkeep-store.js";

/** What the update operations need of a Node. */
export type UpkeepServices = Pick<
  SystemSetupServices,
  "availability" | "database"
>;

const LABELS = {
  ["claude-code"]: "Claude Code",
  ["codex-cli"]: "Codex",
} as const satisfies Record<ConnectionExecutor, string>;

const notApproved = (executor: ConnectionExecutor) =>
  makeNodeRuntimeError(
    "resource_not_found",
    `The ${LABELS[executor]} CLI is not approved yet, so it has no update policy; run 'maia setup' first.`,
  );

/** One CLI's refresh outcome: its last known version, and whether the registry answered this time. */
const refreshItem = (
  executor: ConnectionExecutor,
  answered: Availability,
  known: Availability,
) => {
  const available = known[executor];
  const refreshed = answered[executor] !== undefined;
  return available === undefined
    ? { executor, refreshed }
    : { available, executor, refreshed };
};

/** Asks the public registry now; the answer is advisory and changes no state. */
export const refreshUpkeep = (
  services: UpkeepServices,
): Effect.Effect<ConnectionUpkeepRefreshResult, NodeRuntimeError> => {
  const { availability } = services;
  if (availability === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node cannot reach the public registry.",
      ),
    );
  return availability.refresh.pipe(
    Effect.flatMap((answered) =>
      Effect.map(availability.cached, (known) => ({ answered, known })),
    ),
    Effect.flatMap(({ answered, known }) =>
      parsed(connectionUpkeepRefreshResultSchema, {
        executors: [
          refreshItem("claude-code", answered, known),
          refreshItem("codex-cli", answered, known),
        ],
        method: "connection.upkeep.refresh",
      }),
    ),
  );
};

/**
 * What a policy change would do, bound to a short-lived proof of the actor,
 * command, policy and the approval and policy revision it applies to.
 */
export const previewUpkeep = Effect.fn("Connection.previewUpkeep")(function* (
  services: UpkeepServices,
  actorId: string,
  parameters: ConnectionUpkeepPreviewParameters,
): Effect.fn.Return<ConnectionUpkeepPreviewResult, NodeRuntimeError> {
  const state = yield* services.database.upkeep.state(parameters.executor);
  if (state === undefined)
    return yield* Effect.fail(notApproved(parameters.executor));
  const inputDigest = upkeepDigest(actorId, parameters, state);
  const issued = yield* services.database.systemSetup.issuePreview({
    actorId,
    commandId: parameters.commandId,
    inputDigest,
  });
  return yield* parsed(connectionUpkeepPreviewResultSchema, {
    actorId,
    authorizationRevision: state.authorizationRevision,
    commandId: parameters.commandId,
    current: state.policy,
    executor: parameters.executor,
    ...issued,
    inputDigest,
    method: "connection.upkeep.preview",
    policy: parameters.policy,
    policyRevision: state.policyRevision,
  });
});

const decodeStored = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ policy: Schema.String, policyRevision: Schema.Int }),
  ),
);

const resultOf = (
  parameters: ConnectionUpkeepConfirmParameters,
  persisted: PersistedCommandResult,
): Effect.Effect<ConnectionUpkeepConfirmResult, NodeRuntimeError> =>
  decodeStored(persisted.resultJson).pipe(
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "storage_corrupt",
        "The stored update-policy receipt could not be read.",
      ),
    ),
    Effect.flatMap((stored) =>
      parsed(connectionUpkeepConfirmResultSchema, {
        actorId: persisted.actorId,
        commandId: parameters.commandId,
        delivery: persisted.duplicate ? "duplicate" : "new",
        executor: parameters.executor,
        inputDigest: parameters.inputDigest,
        method: "connection.upkeep.confirm",
        policy: stored.policy,
        policyRevision: stored.policyRevision,
        receipt: commandReceiptFromPersisted(parameters.commandId, persisted),
      }),
    ),
  );

/**
 * Confirms a preview. A command id that already holds a receipt replays it;
 * otherwise the proof must name this actor, command and digest and still be
 * fresh, and the approval and policy revision must still be the previewed
 * ones. The policy change and its receipt commit together.
 */
export const confirmUpkeep = Effect.fn("Connection.confirmUpkeep")(function* (
  services: UpkeepServices,
  actorId: string,
  parameters: ConnectionUpkeepConfirmParameters,
): Effect.fn.Return<ConnectionUpkeepConfirmResult, NodeRuntimeError> {
  const replayed = yield* services.database.upkeep.replay(actorId, parameters);
  if (replayed !== undefined) return yield* resultOf(parameters, replayed);
  yield* services.database.systemSetup.claimPreview({
    actorId,
    commandId: parameters.commandId,
    inputDigest: parameters.inputDigest,
    proof: parameters.proof,
  });
  return yield* resultOf(
    parameters,
    yield* services.database.upkeep.commit(actorId, parameters),
  );
});
