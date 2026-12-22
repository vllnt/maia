import { Effect, type FileSystem, type Layer } from "effect";

import {
  type UpdaterFiles,
  updaterFilesOf,
} from "../../remote/update/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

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
