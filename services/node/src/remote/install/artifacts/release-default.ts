import { Effect, type FileSystem } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import { RemoteInstallError } from "../step/index.js";

/**
 * Names the release of an install that names none: the manifest of the
 * installed release of the version this program runs, or why there is none
 * and what to type. The caller that starts the program provides it.
 */
export type ReleaseDefault = Effect.Effect<
  string,
  NodeRuntimeError,
  FileSystem.FileSystem
>;

/** The release manifest an install takes: the one named, else the default. */
export const releaseManifestOf = (
  release: string | undefined,
  fallback: ReleaseDefault,
): Effect.Effect<string, RemoteInstallError, FileSystem.FileSystem> =>
  release === undefined
    ? fallback.pipe(
        Effect.mapError(
          (error) =>
            new RemoteInstallError({
              code: "artifacts_invalid",
              message: error.message,
            }),
        ),
      )
    : Effect.succeed(release);
