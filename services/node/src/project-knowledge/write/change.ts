import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  commitCommandWithMutation,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import {
  PROJECT_KNOWLEDGE_AGGREGATE,
  type ProjectKnowledgeResult,
  type ProjectKnowledgeStoreContext,
} from "../stored/index.js";

import type { commandIdentity } from "./confirmation.js";

type AddCommitResult = Extract<
  ProjectKnowledgeResult,
  { readonly method: "project.knowledge.add.commit" }
>;
type RemoveConfirmResult = Extract<
  ProjectKnowledgeResult,
  { readonly method: "project.knowledge.remove.confirm" }
>;

const addStoredSchema = Schema.Struct({
  added: Schema.Number,
  fileCount: Schema.Number,
  replaced: Schema.Number,
  totalBytes: Schema.Number,
});
const decodeAddStored = Schema.decodeUnknownSync(
  Schema.fromJsonString(addStoredSchema),
);

const removeStoredSchema = Schema.Struct({
  fileCount: Schema.Number,
  inputDigest: Schema.String,
  removed: Schema.Number,
  totalBytes: Schema.Number,
});
const decodeRemoveStored = Schema.decodeUnknownSync(
  Schema.fromJsonString(removeStoredSchema),
);

/** What one change writes: its receipt identity, the set it leaves and the row changes that make it so. */
export type KnowledgeChange = {
  readonly identity: ReturnType<typeof commandIdentity>;
  readonly mutate: () => void;
  readonly previousRevision: string;
  readonly projectId: string;
  /** Counts and digests: the journal caps a result at 64 KiB, and file text never rides in a receipt. */
  readonly result: {
    readonly fileCount: number;
    readonly totalBytes: number;
  } & Readonly<Record<string, number | string>>;
};

/**
 * Journals one change with its receipt and its `project.knowledge.changed`
 * event in a single transaction, at the revision the caller expects. A
 * command ID already used returns its first receipt.
 */
export const commitKnowledgeChange = (
  context: ProjectKnowledgeStoreContext,
  change: KnowledgeChange,
): PersistedCommandResult =>
  commitCommandWithMutation({
    database: context.database,
    input: {
      ...change.identity,
      aggregateId: change.projectId,
      aggregateType: PROJECT_KNOWLEDGE_AGGREGATE,
      eventPayloadJson: JSON.stringify({
        fileCount: change.result.fileCount,
        previousRevision: change.previousRevision,
        projectId: change.projectId,
        revision: (BigInt(change.previousRevision) + 1n).toString(),
        totalBytes: change.result.totalBytes,
      }),
      eventType: "project.knowledge.changed",
      expectedRevision: BigInt(change.previousRevision),
      resultJson: JSON.stringify(change.result),
      targetId: change.projectId,
      targetType: PROJECT_KNOWLEDGE_AGGREGATE,
    },
    mutate: change.mutate,
    recordedAt: context.now,
  });

const changeFields = (
  parameters: { readonly commandId: string; readonly projectId: string },
  persisted: PersistedCommandResult,
  counts: { readonly fileCount: number; readonly totalBytes: number },
) => ({
  actorId: persisted.actorId,
  commandId: parameters.commandId,
  delivery: persisted.duplicate ? ("duplicate" as const) : ("new" as const),
  expectedRevision: (BigInt(persisted.aggregateRevision) - 1n).toString(),
  fileCount: counts.fileCount,
  projectId: parameters.projectId,
  receipt: commandReceiptFromPersisted(parameters.commandId, persisted),
  revision: persisted.aggregateRevision,
  totalBytes: counts.totalBytes,
});

/** A commit's result, read back from its receipt, so a retry answers as the first call did. */
export const addResultFromCommand = (
  parameters: { readonly commandId: string; readonly projectId: string },
  persisted: PersistedCommandResult,
): AddCommitResult => {
  const stored = decodeAddStored(persisted.resultJson);
  return {
    ...changeFields(parameters, persisted, stored),
    added: stored.added,
    method: "project.knowledge.add.commit",
    replaced: stored.replaced,
  };
};

export const removeResultFromCommand = (
  parameters: { readonly commandId: string; readonly projectId: string },
  persisted: PersistedCommandResult,
): RemoveConfirmResult => {
  const stored = decodeRemoveStored(persisted.resultJson);
  return {
    ...changeFields(parameters, persisted, stored),
    inputDigest: stored.inputDigest,
    method: "project.knowledge.remove.confirm",
    removed: stored.removed,
  };
};
