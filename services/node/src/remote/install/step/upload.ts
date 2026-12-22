import { Duration, Effect, FileSystem } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { RemoteCommand, RemoteScriptResult } from "../../command/index.js";
import type { FileTree } from "../../host/index.js";

import { RemoteInstallError } from "./error.js";
import { runStep } from "./runner.js";

/** Streams one local file into a remote upload script. */
export const uploadFile = (
  step: string,
  script: string,
  source: string,
): Effect.Effect<
  RemoteScriptResult,
  RemoteInstallError,
  FileSystem.FileSystem | RemoteCommand
> =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
    runStep(step, script, {
      compress: true,
      deadline: Duration.minutes(15),
      stdin: fileSystem.stream(source),
    }),
  );

const archiveCommand = (tree: FileTree) =>
  ChildProcess.make(
    "tar",
    [
      "--format",
      "ustar",
      "-cf",
      "-",
      "-C",
      tree.root,
      "--",
      ...tree.files.map((file) => file.path),
    ],
    {
      env: { ["COPYFILE_DISABLE"]: "1" },
      extendEnv: true,
      stderr: "ignore",
      stdin: "ignore",
      stdout: "pipe",
    },
  );

const archiveFailure = (message: string) =>
  new RemoteInstallError({ code: "artifacts_invalid", message });

/**
 * Streams a POSIX tar of the package's listed files (no extended
 * attributes) into a remote unpack script, and requires the local tar to
 * succeed too.
 */
export const uploadArchive = (
  step: string,
  script: string,
  tree: FileTree,
): Effect.Effect<
  RemoteScriptResult,
  RemoteInstallError,
  ChildProcessSpawner | RemoteCommand
> =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner;
      const archive = yield* spawner
        .spawn(archiveCommand(tree))
        .pipe(Effect.mapError((error) => archiveFailure(error.message)));
      const result = yield* runStep(step, script, {
        compress: true,
        deadline: Duration.minutes(15),
        stdin: archive.stdout,
      });
      const code = yield* archive.exitCode.pipe(
        Effect.mapError((error) => archiveFailure(error.message)),
      );
      return Number(code) === 0
        ? result
        : yield* Effect.fail(
            archiveFailure("tar could not archive the package."),
          );
    }),
  );
