import { delimiter, isAbsolute, join, resolve } from "node:path";

import { Effect, type FileSystem, Option } from "effect";

import { isExecutableFile, isInside } from "../files/index.js";

const executableOrNone = (real: string): Effect.Effect<Option.Option<string>> =>
  isExecutableFile(real).pipe(
    Effect.map((executable) =>
      executable ? Option.some(real) : Option.none<string>(),
    ),
  );

export const realExecutable = (
  fileSystem: FileSystem.FileSystem,
  candidate: string,
): Effect.Effect<Option.Option<string>> =>
  fileSystem.realPath(candidate).pipe(
    Effect.matchEffect({
      onFailure: () => Effect.succeed(Option.none<string>()),
      onSuccess: executableOrNone,
    }),
  );

const firstOnPath = (
  fileSystem: FileSystem.FileSystem,
  folders: readonly string[],
  name: string,
): Effect.Effect<Option.Option<string>> => {
  const [folder, ...rest] = folders;
  if (folder === undefined) return Effect.succeed(Option.none());
  return realExecutable(fileSystem, join(folder, name)).pipe(
    Effect.flatMap((found) =>
      Option.isSome(found)
        ? Effect.succeed(found)
        : firstOnPath(fileSystem, rest, name),
    ),
  );
};

/**
 * Resolves the setup executable: an absolute path, a path inside the
 * worktree, or a bare name on the Node's PATH; never a relative path that
 * leaves the worktree.
 */
export const resolveSetupExecutable = (
  fileSystem: FileSystem.FileSystem,
  input: {
    readonly name: string;
    readonly pathValue?: string;
    readonly worktreeRoot: string;
  },
): Effect.Effect<Option.Option<string>> => {
  if (isAbsolute(input.name)) return realExecutable(fileSystem, input.name);
  if (input.name.includes("/"))
    return realExecutable(
      fileSystem,
      resolve(input.worktreeRoot, input.name),
    ).pipe(
      Effect.map(Option.filter((real) => isInside(input.worktreeRoot, real))),
    );
  return firstOnPath(
    fileSystem,
    (input.pathValue ?? "")
      .split(delimiter)
      .filter((folder) => isAbsolute(folder)),
    input.name,
  );
};
