import { Effect, Schema } from "effect";

import type {
  ApplyConfirmation,
  NodeUpdateDatabaseOperations,
  RollbackConfirmation,
} from "../../node-update/index.js";
import {
  applySource,
  pauseWith,
  requestApply,
  requestRollback,
  resumeWith,
  rollbackSource,
  setPolicyWith,
  type UpdatePolicy,
  updatePolicySchema,
} from "../../remote/update/index.js";
import type { PersistedCommandResult } from "../../storage/journal/index.js";

import type { OnHost } from "./host.js";

const decodePause = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ reason: Schema.optionalKey(Schema.String) }),
  ),
);
const decodeRollback = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ from: Schema.String, node: Schema.String }),
  ),
);
const decodeApply = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      from: Schema.String,
      node: Schema.String,
      to: Schema.String,
    }),
  ),
);
const decodePolicyChange = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ value: updatePolicySchema })),
);

const receiptOf = (stored: PersistedCommandResult) => ({
  receiptId: stored.receiptId,
  replayed: stored.duplicate,
  revision: stored.aggregateRevision,
});

export const rollbackOperations = (
  database: NodeUpdateDatabaseOperations,
  onHost: OnHost,
) => ({
  confirmRollback: (actorId: string, request: RollbackConfirmation) =>
    Effect.map(
      database.recordNodeUpdateRollback(
        actorId,
        request,
        onHost((files) => requestRollback(files, request.node, request.from)),
      ),
      (stored) => ({
        ...decodeRollback(stored.resultJson),
        ...receiptOf(stored),
      }),
    ),
  previewRollback: (
    actorId: string,
    input: { readonly commandId: string; readonly node: string },
  ) =>
    onHost((files) => rollbackSource(files, input.node)).pipe(
      Effect.flatMap((from) =>
        database.previewNodeUpdateRollback(actorId, { ...input, from }),
      ),
    ),
});

/** An update asks the updater to install the release it found on one Node; the updater does it on its next run. */
export const applyOperations = (
  database: NodeUpdateDatabaseOperations,
  onHost: OnHost,
) => ({
  confirmApply: (actorId: string, request: ApplyConfirmation) =>
    Effect.map(
      database.recordNodeUpdateApply(
        actorId,
        request,
        onHost((files) => requestApply(files, request.node, request)),
      ),
      (stored) => ({
        ...decodeApply(stored.resultJson),
        ...receiptOf(stored),
      }),
    ),
  previewApply: (
    actorId: string,
    input: { readonly commandId: string; readonly node: string },
  ) =>
    onHost((files) => applySource(files, input.node)).pipe(
      Effect.flatMap((versions) =>
        database.previewNodeUpdateApply(actorId, { ...input, ...versions }),
      ),
    ),
});

export const pauseOf =
  (database: NodeUpdateDatabaseOperations, onHost: OnHost) =>
  (
    actorId: string,
    input: { readonly commandId: string; readonly reason?: string },
  ) =>
    Effect.map(
      database.recordNodeUpdatePause(
        actorId,
        {
          commandId: input.commandId,
          method: "node.update.pause",
          ...(input.reason === undefined ? {} : { reason: input.reason }),
        },
        onHost((files) => pauseWith(files, input.reason ?? "")),
      ),
      (stored) => ({
        ...decodePause(stored.resultJson),
        paused: true as const,
        ...receiptOf(stored),
      }),
    );

export const resumeOf =
  (database: NodeUpdateDatabaseOperations, onHost: OnHost) =>
  (actorId: string, input: { readonly commandId: string }) =>
    Effect.map(
      database.recordNodeUpdatePause(
        actorId,
        { commandId: input.commandId, method: "node.update.resume" },
        onHost(resumeWith),
      ),
      (stored) => ({ paused: false as const, ...receiptOf(stored) }),
    );

export const policySetOf =
  (database: NodeUpdateDatabaseOperations, onHost: OnHost) =>
  (
    actorId: string,
    input: {
      readonly commandId: string;
      readonly revision: string;
      readonly value: UpdatePolicy;
    },
  ) =>
    Effect.map(
      database.recordNodeUpdatePolicy(
        actorId,
        input,
        onHost((files) => setPolicyWith(files, input.value)),
      ),
      (stored) => ({
        ...decodePolicyChange(stored.resultJson),
        ...receiptOf(stored),
      }),
    );
