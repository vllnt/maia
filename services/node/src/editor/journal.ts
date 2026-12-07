import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  EDITOR_AGGREGATE_TYPE,
  type EditorOpenParameters,
  type EditorOpenResult,
  editorOpenResultSchema,
} from "@maiaos/protocol";
import { Effect, Schema, type Semaphore } from "effect";
import { constVoid } from "effect/Function";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
  wrapStoreRead,
  wrapStoreWrite,
} from "../storage/journal/index.js";

/** What one open names: who asked, with which command, for which target and file. */
export type EditorOpenIdentity = {
  readonly actorId: string;
  readonly commandId: string;
  readonly method: "editor.open";
  readonly requestDigest: string;
  readonly target: EditorOpenResult["target"];
};

/** What a receipt keeps of an open: the editor and the file, never an absolute path. */
export type EditorOpenStored = Pick<EditorOpenResult, "editor" | "path">;

export const editorOpenIdentity = (
  actorId: string,
  parameters: EditorOpenParameters,
): EditorOpenIdentity => {
  const target: EditorOpenResult["target"] =
    parameters.sessionId === undefined
      ? { id: parameters.projectId ?? "", kind: "project" }
      : { id: parameters.sessionId, kind: "session" };
  // Keys keep this order, and an absent field drops out of the text.
  const request = JSON.stringify({
    actorId,
    commandId: parameters.commandId,
    editorId: parameters.editorId,
    line: parameters.line,
    path: parameters.path,
    schema: "maia.editor/command/v1",
    target,
  });
  return {
    actorId,
    commandId: parameters.commandId,
    method: "editor.open",
    requestDigest: createHash("sha256").update(request).digest("hex"),
    target,
  };
};

const decodeStored = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const invalidResult = (error: unknown) =>
  makeNodeRuntimeError(
    "internal_error",
    error instanceof Error ? error.message : "The editor result is invalid.",
  );

const resultOf = (
  identity: EditorOpenIdentity,
  persisted: PersistedCommandResult,
  stored: Readonly<Record<string, unknown>>,
) =>
  Effect.try({
    catch: invalidResult,
    try: () =>
      editorOpenResultSchema.parse({
        ...stored,
        commandId: identity.commandId,
        delivery: persisted.duplicate ? "duplicate" : "new",
        method: identity.method,
        receipt: commandReceiptFromPersisted(identity.commandId, persisted),
        target: identity.target,
      }),
  });

const resultFrom = (
  identity: EditorOpenIdentity,
  persisted: PersistedCommandResult,
): Effect.Effect<EditorOpenResult, NodeRuntimeError> =>
  persisted.method === identity.method
    ? decodeStored(persisted.resultJson).pipe(
        Effect.mapError(invalidResult),
        Effect.flatMap((stored) => resultOf(identity, persisted, stored)),
      )
    : Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The command identifier was already used for another request.",
        ),
      );

/** Commits one open as a command, with its event on the opened target's `editor` stream. */
const commitOpen = (
  database: DatabaseSync,
  open: {
    readonly identity: EditorOpenIdentity;
    readonly stored: EditorOpenStored;
  },
  recordedAt: string,
) => {
  const { identity, stored } = open;
  const { id } = identity.target;
  const aggregate = { aggregateId: id, aggregateType: EDITOR_AGGREGATE_TYPE };
  const revision = getAggregateRevision(database, aggregate) ?? "0";
  const event = { editorId: stored.editor.id, target: identity.target };
  return commitCommandWithMutation({
    database,
    input: {
      ...identity,
      ...aggregate,
      eventPayloadJson: JSON.stringify(event),
      eventType: "editor.opened",
      expectedRevision: BigInt(revision),
      resultJson: JSON.stringify(stored),
      targetId: id,
      targetType: EDITOR_AGGREGATE_TYPE,
    },
    mutate: constVoid,
    recordedAt,
  });
};

export type EditorDatabaseOperations = {
  /** The open this command already made, which a retry replays without opening again. */
  readonly findEditorOpen: (
    identity: EditorOpenIdentity,
  ) => Effect.Effect<EditorOpenResult | undefined, NodeRuntimeError>;
  /** Receipts an open on the target's `editor` stream. */
  readonly recordEditorOpen: (
    identity: EditorOpenIdentity,
    stored: EditorOpenStored,
  ) => Effect.Effect<EditorOpenResult, NodeRuntimeError>;
};

/** Editor opens share the Node's single writer and its command journal. */
export const makeEditorDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): EditorDatabaseOperations => ({
  findEditorOpen: (identity) =>
    wrapStoreRead(() => findPersistedCommand(database, identity)).pipe(
      Effect.flatMap((persisted) =>
        persisted === undefined
          ? Effect.succeed(persisted)
          : resultFrom(identity, persisted),
      ),
    ),
  recordEditorOpen: (identity, stored) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      commitOpen(database, { identity, stored }, now),
    ).pipe(Effect.flatMap((persisted) => resultFrom(identity, persisted))),
});
