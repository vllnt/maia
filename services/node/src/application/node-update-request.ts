import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect, type FileSystem, type Layer, Schema } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import type {
  NodeUpdateDatabaseOperations,
  RollbackConfirmation,
} from "../node-update/index.js";
import {
  defaultUpdaterFiles,
  pauseWith,
  readOverview,
  requestRollback,
  resumeWith,
  rollbackSource,
  type UpdaterFiles,
} from "../remote/update/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { PersistedCommandResult } from "../storage/journal/index.js";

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

const receiptOf = (stored: PersistedCommandResult) => ({
  receiptId: stored.receiptId,
  replayed: stored.duplicate,
  revision: stored.aggregateRevision,
});

type UpdaterFailure = { readonly code: string; readonly message: string };

const refusalCode = (code: string) => {
  if (code === "not_installed") return "resource_not_found";
  if (code === "step_failed") return "storage_failed";
  return "storage_conflict";
};

/** The updater's failure as the Node reports it: a Node it cannot find, a file it cannot write, or a state or lock that refuses the request. */
const refusal = (error: UpdaterFailure): NodeRuntimeError =>
  makeNodeRuntimeError(refusalCode(error.code), error.message);

const updaterFiles = defaultUpdaterFiles.pipe(
  Effect.catchDefect(() =>
    Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "HOME is not set, so the updater's files cannot be found.",
      ),
    ),
  ),
);

type OnHost = <TValue>(
  use: (
    files: UpdaterFiles,
  ) => Effect.Effect<TValue, UpdaterFailure, FileSystem.FileSystem>,
) => Effect.Effect<TValue, NodeRuntimeError>;

/** Runs an updater step on this machine's files, with the file system the Node runs on. */
const hostOn =
  (host: Layer.Layer<FileSystem.FileSystem>): OnHost =>
  (use) =>
    updaterFiles.pipe(
      Effect.flatMap((files) =>
        use(files).pipe(Effect.provide(host), Effect.mapError(refusal)),
      ),
    );

const rollbackOperations = (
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

const pauseOf =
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

const resumeOf =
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

/**
 * The updater on this Node's machine: its pause flag and state live in the
 * home state directory, the same files `maia-node remote pause` and the timer
 * use, so a request here and a command in a shell act on one updater.
 */
export const makeNodeUpdate = (
  database: NodeUpdateDatabaseOperations,
  host: Layer.Layer<FileSystem.FileSystem> = NodeFileSystem.layer,
) => {
  const onHost = hostOn(host);
  return {
    ...rollbackOperations(database, onHost),
    pause: pauseOf(database, onHost),
    resume: resumeOf(database, onHost),
    show: Effect.zipWith(
      database.readNodeUpdateRevision,
      onHost(readOverview),
      (revision, overview) => ({ ...overview, revision }),
    ),
  };
};

type NodeUpdateService = ReturnType<typeof makeNodeUpdate>;

export type NodeUpdateRequestServices = {
  readonly database: NodeUpdateDatabaseOperations;
  /** The files the updater reads and writes; the Node's own home unless a test supplies one. */
  readonly host?: Layer.Layer<FileSystem.FileSystem>;
  readonly profile: string;
};

type NodeUpdateRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `node.update.${string}` }
>;
type NodeUpdateResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `node.update.${string}` }
>;

const tagged =
  <TMethod extends string>(method: TMethod) =>
  <TResult extends object>(result: TResult) => ({ ...result, method });

const run = (
  update: NodeUpdateService,
  actorId: string,
  request: NodeUpdateRequest,
): Effect.Effect<NodeUpdateResult, NodeRuntimeError> => {
  switch (request.method) {
    case "node.update.show":
      return Effect.map(update.show, tagged(request.method));
    case "node.update.pause":
      return Effect.map(
        update.pause(actorId, request.parameters),
        tagged(request.method),
      );
    case "node.update.resume":
      return Effect.map(
        update.resume(actorId, request.parameters),
        tagged(request.method),
      );
    case "node.update.rollback.preview":
      return Effect.map(
        update.previewRollback(actorId, request.parameters),
        tagged(request.method),
      );
    case "node.update.rollback.confirm":
      return Effect.map(
        update.confirmRollback(actorId, request.parameters),
        tagged(request.method),
      );
  }
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Update controls require an authenticated operator without an Invocation attachment.",
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person or the coordinator the operator runs. Every update operation, a read
 * as much as a change, needs that operator; an attached principal never
 * upgrades.
 */
export const executeNodeUpdateRequest = Effect.fn("NodeUpdate.executeRequest")(
  function* (
    services: NodeUpdateRequestServices,
    request: NodeUpdateRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<NodeUpdateResult, NodeRuntimeError> {
    const { database, host, profile } = services;
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    return yield* run(makeNodeUpdate(database, host), client.actorId, request);
  },
);
