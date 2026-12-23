import { Effect, type FileSystem, type Layer } from "effect";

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
  type UpdaterFiles,
  updaterFilesOf,
} from "../../remote/update/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  decodeApply,
  decodePause,
  decodeRollback,
  receiptOf,
} from "./decode.js";

type UpdaterFailure = { readonly code: string; readonly message: string };

const refusalCode = (code: string) => {
  if (code === "not_installed") return "resource_not_found";
  if (code === "step_failed") return "storage_failed";
  return "storage_conflict";
};

/** The updater's failure as the Node reports it: a Node it cannot find, a file it cannot write, or a state or lock that refuses the request. */
const refusal = (error: UpdaterFailure): NodeRuntimeError =>
  makeNodeRuntimeError(refusalCode(error.code), error.message);

/** The updater files of the profile this Node serves; a machine without HOME fails with a reason. */
const updaterFiles = (profile: string) =>
  updaterFilesOf(profile).pipe(
    Effect.mapError(refusal),
    Effect.catchDefect(() =>
      Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "HOME is not set, so the updater's files cannot be found.",
        ),
      ),
    ),
  );

export type OnHost = <TValue>(
  use: (
    files: UpdaterFiles,
  ) => Effect.Effect<TValue, UpdaterFailure, FileSystem.FileSystem>,
) => Effect.Effect<TValue, NodeRuntimeError>;

/** Runs an updater step on the files of this Node's profile, with the file system the Node runs on. */
export const hostOn =
  (host: Layer.Layer<FileSystem.FileSystem>, profile: string): OnHost =>
  (use) =>
    updaterFiles(profile).pipe(
      Effect.flatMap((files) => use(files).pipe(Effect.mapError(refusal))),
      Effect.provide(host),
    );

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
