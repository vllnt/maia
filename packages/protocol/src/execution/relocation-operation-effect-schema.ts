import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

import {
  EXECUTION_RELOCATION_SCHEMA_VERSION,
  MAX_EXECUTION_RELOCATION_BLOCKERS,
  MAX_EXECUTION_RELOCATION_CHECKPOINT_BYTES,
} from "./relocation-operation-version.js";
import { LOCAL_HOST_PROFILE_ID } from "./version.js";

const revisionEffectSchema = aggregateRevisionEffectSchema;
const sha256DigestEffectSchema = Schema.String.check(
  Schema.makeFilter((value) => /^sha256:[a-f0-9]{64}$/u.test(value), {
    expected: "a lowercase SHA-256 digest",
  }),
);
const gitRevisionEffectSchema = Schema.String.check(
  Schema.makeFilter((value) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value), {
    expected: "an exact Git object revision",
  }),
);

export const executionRelocationBlockerEffectSchema = Schema.Literals([
  "runtime_bound",
  "session_not_idle",
  "source_dirty",
  "source_placement_missing",
  "target_profile_unsupported",
  "turn_active",
]);

export const executionRelocationPhaseEffectSchema = Schema.Literals([
  "checkpointing",
  "completed",
  "creating_standby",
  "cutover_committed",
  "draining_source",
  "failed",
  "outcome_unknown",
  "prepared",
]);

export const executionRelocationCheckpointEffectSchema = Schema.Struct({
  byteLength: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(MAX_EXECUTION_RELOCATION_CHECKPOINT_BYTES),
  ),
  contentDigest: sha256DigestEffectSchema,
  createdAt: recordedAtEffectSchema,
  id: protocolIdentifierEffectSchema,
  kind: Schema.Literal("local-identity"),
  schemaVersion: Schema.Literal(EXECUTION_RELOCATION_SCHEMA_VERSION),
  sourceInstanceId: protocolIdentifierEffectSchema,
  sourceRevision: gitRevisionEffectSchema,
  targetInstanceId: protocolIdentifierEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
});

const relocationOperationCommonFields = {
  commandId: protocolIdentifierEffectSchema,
  id: protocolIdentifierEffectSchema,
  revision: revisionEffectSchema,
  schemaVersion: Schema.Literal(EXECUTION_RELOCATION_SCHEMA_VERSION),
  sessionId: protocolIdentifierEffectSchema,
  sourceInstanceId: protocolIdentifierEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
} as const;

export const executionRelocationOperationEffectSchema = Schema.Union([
  Schema.Struct({
    ...relocationOperationCommonFields,
    cleanup: Schema.Literal("pending"),
    phase: Schema.Literals(["checkpointing", "creating_standby", "prepared"]),
    state: Schema.Literals(["dispatching", "prepared"]),
  }),
  Schema.Struct({
    ...relocationOperationCommonFields,
    checkpointId: protocolIdentifierEffectSchema,
    cleanup: Schema.Literal("clean"),
    fencingEpoch: revisionEffectSchema,
    phase: Schema.Literals([
      "completed",
      "cutover_committed",
      "draining_source",
    ]),
    placementRevision: revisionEffectSchema,
    state: Schema.Literal("succeeded"),
    targetInstanceId: protocolIdentifierEffectSchema,
  }),
  Schema.Struct({
    ...relocationOperationCommonFields,
    cleanup: Schema.Literal("clean"),
    failure: executionRelocationBlockerEffectSchema,
    phase: Schema.Literal("failed"),
    state: Schema.Literal("failed"),
  }),
  Schema.Struct({
    ...relocationOperationCommonFields,
    cleanup: Schema.Literal("unknown"),
    phase: Schema.Literal("outcome_unknown"),
    state: Schema.Literal("outcome_unknown"),
  }),
]);

const relocationPlanEffectSchema = Schema.Struct({
  blockers: Schema.Array(executionRelocationBlockerEffectSchema).check(
    Schema.isMaxLength(MAX_EXECUTION_RELOCATION_BLOCKERS),
  ),
  digest: sha256DigestEffectSchema,
  eligible: Schema.Boolean,
  expectedFencingEpoch: revisionEffectSchema,
  expectedPlacementRevision: revisionEffectSchema,
  expectedSessionRevision: revisionEffectSchema,
  id: protocolIdentifierEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
  sourceInstanceId: protocolIdentifierEffectSchema,
  targetProfileId: Schema.Literal(LOCAL_HOST_PROFILE_ID),
  workspaceId: protocolIdentifierEffectSchema,
}).check(
  Schema.makeFilter((plan) => plan.eligible === (plan.blockers.length === 0), {
    expected: "a relocation plan whose eligibility matches its blockers",
  }),
);

export const executionRelocationPlanParametersEffectSchema = Schema.Struct({
  expectedFencingEpoch: revisionEffectSchema,
  expectedPlacementRevision: revisionEffectSchema,
  expectedSessionRevision: revisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
  targetProfileId: Schema.Literal(LOCAL_HOST_PROFILE_ID),
});

export const executionRelocationPlanResultEffectSchema = Schema.Struct({
  method: Schema.Literal("execution.relocation.plan"),
  plan: relocationPlanEffectSchema,
});

export const executionRelocationApplyParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedFencingEpoch: revisionEffectSchema,
  expectedPlacementRevision: revisionEffectSchema,
  expectedSessionRevision: revisionEffectSchema,
  planDigest: sha256DigestEffectSchema,
  planId: protocolIdentifierEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
});

export const executionRelocationApplyResultEffectSchema = Schema.Struct({
  checkpoint: Schema.optional(executionRelocationCheckpointEffectSchema),
  delivery: Schema.Literals(["duplicate", "new"]),
  method: Schema.Literal("execution.relocation.apply"),
  operation: executionRelocationOperationEffectSchema,
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.actorId === "actor_local_user" &&
      result.receipt.commandId === result.operation.commandId &&
      result.receipt.method === result.method &&
      result.receipt.target.id === result.operation.sessionId &&
      result.receipt.target.type === "session" &&
      (result.operation.state === "succeeded"
        ? result.checkpoint?.id === result.operation.checkpointId
        : result.checkpoint === undefined),
    { expected: "an exact receipt-backed local relocation projection" },
  ),
);

export const executionRelocationShowParametersEffectSchema = Schema.Struct({
  relocationId: protocolIdentifierEffectSchema,
});

export const executionRelocationShowResultEffectSchema = Schema.Struct({
  checkpoint: Schema.optional(executionRelocationCheckpointEffectSchema),
  method: Schema.Literal("execution.relocation.show"),
  operation: executionRelocationOperationEffectSchema,
});

export const executionRelocationReconcileParametersEffectSchema = Schema.Struct(
  {
    commandId: protocolIdentifierEffectSchema,
    expectedOperationRevision: revisionEffectSchema,
    relocationId: protocolIdentifierEffectSchema,
  },
);

export const executionRelocationReconcileResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["duplicate", "new"]),
  method: Schema.Literal("execution.relocation.reconcile"),
  operation: executionRelocationOperationEffectSchema,
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.actorId === "actor_local_user" &&
      result.receipt.method === result.method &&
      result.receipt.target.id === result.operation.sessionId &&
      result.receipt.target.type === "session",
    { expected: "a receipt-backed relocation reconciliation projection" },
  ),
);

export const executionRelocationRequestPayloadEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("execution.relocation.apply"),
    parameters: executionRelocationApplyParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.relocation.plan"),
    parameters: executionRelocationPlanParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.relocation.reconcile"),
    parameters: executionRelocationReconcileParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.relocation.show"),
    parameters: executionRelocationShowParametersEffectSchema,
  }),
]);

export const executionRelocationSuccessResultEffectSchema = Schema.Union([
  executionRelocationApplyResultEffectSchema,
  executionRelocationPlanResultEffectSchema,
  executionRelocationReconcileResultEffectSchema,
  executionRelocationShowResultEffectSchema,
]);
