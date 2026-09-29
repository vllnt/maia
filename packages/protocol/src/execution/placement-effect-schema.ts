import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

import { EXECUTION_PLACEMENT_SCHEMA_VERSION } from "./placement-version.js";

const revisionEffectSchema = aggregateRevisionEffectSchema;
const unavailableAuthorityEffectSchema = Schema.Struct({
  reason: Schema.Literal("local_provider_unbound"),
  status: Schema.Literal("unavailable"),
});
const unavailableLeaseEffectSchema = Schema.Struct({
  reason: Schema.Literal("worker_lease_unimplemented"),
  status: Schema.Literal("unavailable"),
});
const placementSelectionEffectSchema = Schema.Union([
  Schema.Struct({
    id: protocolIdentifierEffectSchema,
    kind: Schema.Literal("profile"),
    revision: revisionEffectSchema,
    source: Schema.Literal("workspace"),
  }),
  Schema.Struct({
    id: protocolIdentifierEffectSchema,
    kind: Schema.Literal("policy"),
    revision: revisionEffectSchema,
    source: Schema.Literals(["node-default", "workspace"]),
  }),
]);
const placementCommonFields = {
  authority: unavailableAuthorityEffectSchema,
  createdAt: recordedAtEffectSchema,
  fencingEpoch: revisionEffectSchema,
  id: protocolIdentifierEffectSchema,
  instanceId: protocolIdentifierEffectSchema,
  instanceRevision: revisionEffectSchema,
  lease: unavailableLeaseEffectSchema,
  profileId: protocolIdentifierEffectSchema,
  profileRevision: revisionEffectSchema,
  revision: revisionEffectSchema,
  schemaVersion: Schema.Literal(EXECUTION_PLACEMENT_SCHEMA_VERSION),
  selection: placementSelectionEffectSchema,
  state: Schema.Literal("current"),
  updatedAt: recordedAtEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: revisionEffectSchema,
} as const;

const placementSelectionMatchesProfile = (placement: {
  readonly profileId: string;
  readonly profileRevision: string;
  readonly selection: {
    readonly id: string;
    readonly kind: "policy" | "profile";
    readonly revision: string;
    readonly source: "node-default" | "workspace";
  };
}): boolean =>
  placement.selection.kind === "policy" ||
  (placement.selection.source === "workspace" &&
    placement.selection.id === placement.profileId &&
    placement.selection.revision === placement.profileRevision);

export const sessionPlacementEffectSchema = Schema.Struct({
  ...placementCommonFields,
  kind: Schema.Literal("session"),
  sessionId: protocolIdentifierEffectSchema,
  sessionRevision: revisionEffectSchema,
}).check(
  Schema.makeFilter(placementSelectionMatchesProfile, {
    expected: "a Session placement with an exact profile selection snapshot",
  }),
);

export const attemptPlacementEffectSchema = Schema.Struct({
  ...placementCommonFields,
  attemptId: protocolIdentifierEffectSchema,
  attemptRevision: revisionEffectSchema,
  kind: Schema.Literal("attempt"),
  runId: protocolIdentifierEffectSchema,
  taskId: protocolIdentifierEffectSchema,
}).check(
  Schema.makeFilter(placementSelectionMatchesProfile, {
    expected: "an Attempt placement with an exact profile selection snapshot",
  }),
);

export const executionPlacementEffectSchema = Schema.Union([
  sessionPlacementEffectSchema,
  attemptPlacementEffectSchema,
]);

const createCommonFields = {
  commandId: protocolIdentifierEffectSchema,
  expectedFencingEpoch: Schema.Literal("0"),
  expectedInstanceRevision: revisionEffectSchema,
  expectedPlacementRevision: Schema.Literal("0"),
  expectedWorkspaceRevision: revisionEffectSchema,
  instanceId: protocolIdentifierEffectSchema,
} as const;

export const sessionPlacementCreateParametersEffectSchema = Schema.Struct({
  ...createCommonFields,
  expectedSessionRevision: revisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
});

export const attemptPlacementCreateParametersEffectSchema = Schema.Struct({
  ...createCommonFields,
  attemptId: protocolIdentifierEffectSchema,
  expectedAttemptRevision: revisionEffectSchema,
  runId: protocolIdentifierEffectSchema,
  taskId: protocolIdentifierEffectSchema,
});

const placementReceiptMatches = (input: {
  readonly method: string;
  readonly placement: { readonly id: string; readonly revision: string };
  readonly receipt: {
    readonly actorId: string;
    readonly aggregateRevision: string;
    readonly method: string;
    readonly target: { readonly id: string; readonly type: string };
  };
}): boolean =>
  input.receipt.actorId === "actor_local_user" &&
  input.receipt.aggregateRevision === input.placement.revision &&
  input.receipt.method === input.method &&
  input.receipt.target.id === input.placement.id &&
  input.receipt.target.type === "execution-placement";

export const sessionPlacementCreateResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("execution.placement.create"),
  placement: sessionPlacementEffectSchema,
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(placementReceiptMatches, {
    expected: "a Session placement receipt matching its immutable placement",
  }),
);

export const attemptPlacementCreateResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("execution.placement.create"),
  placement: attemptPlacementEffectSchema,
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(placementReceiptMatches, {
    expected: "an Attempt placement receipt matching its immutable placement",
  }),
);

export const executionPlacementCreateParametersEffectSchema = Schema.Union([
  sessionPlacementCreateParametersEffectSchema,
  attemptPlacementCreateParametersEffectSchema,
]);
export const executionPlacementCreateResultEffectSchema = Schema.Union([
  sessionPlacementCreateResultEffectSchema,
  attemptPlacementCreateResultEffectSchema,
]);
export const executionPlacementShowParametersEffectSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("session"),
    ownerId: protocolIdentifierEffectSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("attempt"),
    ownerId: protocolIdentifierEffectSchema,
  }),
]);
export const executionPlacementShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("execution.placement.show"),
  placement: executionPlacementEffectSchema,
});
