import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";

import { Effect, type FileSystem, Option } from "effect";

import { canonicalJson, hash } from "../../../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import { sessionWorktreePolicy } from "../config/index.js";
import { digestRegularFile, isInside, pathKind } from "../files/index.js";

import type { ProjectScriptRole } from "./contract.js";

/** A file the command names: the path as named, and the SHA-256 of the file it resolves to. */
type SetupFile = { readonly path: string; readonly sha256: string };

/** A Project's setup script as the worktree holds it: its command and the files it names. */
export type SetupScript = {
  readonly command: readonly string[];
  /** SHA-256 over the command and its files; a person confirms this value. */
  readonly digest: string;
  readonly files: readonly SetupFile[];
};

const WRAP_IT =
  'Put the commands in a script file in the worktree and name that file, for example ["/bin/sh", "scripts/setup.sh"].';

const refused = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

const namesOutside = (reading: Reading, what: string): NodeRuntimeError =>
  refused(
    `The Project ${reading.role} command names ${JSON.stringify(reading.argument)}, ${what}. Name a file inside the worktree.`,
  );

const insideProc = (path: string): boolean =>
  path === "/proc" || path.startsWith("/proc/");

/** One command argument under review, with what a refusal needs to name it. */
type Reading = {
  readonly argument: string;
  readonly fileSystem: FileSystem.FileSystem;
  /** The command's first word: the program, which may be a system tool outside the worktree. */
  readonly program: boolean;
  readonly role: ProjectScriptRole;
  readonly root: string;
};

/**
 * The directory that holds a named path, resolved through every link, or none
 * when the directory does not exist (the argument then names nothing).
 */
const realFolder = (
  reading: Reading,
  folder: string,
): Effect.Effect<Option.Option<string>, NodeRuntimeError> =>
  reading.fileSystem.realPath(folder).pipe(
    Effect.map(Option.some),
    Effect.catch(() =>
      pathKind(folder).pipe(
        Effect.flatMap((kind) =>
          kind === "missing"
            ? Effect.succeed(Option.none<string>())
            : Effect.fail(namesOutside(reading, "a path that leads nowhere")),
        ),
      ),
    ),
  );

/**
 * Where a link at `path` ends: inside the worktree, or the review fails. A
 * link into `/proc` fails too, because `/proc` shows the Node its own process
 * and the command its own.
 */
const linkEnd = (
  reading: Reading,
  path: string,
): Effect.Effect<string, NodeRuntimeError> =>
  reading.fileSystem.readLink(path).pipe(
    Effect.mapError(() => namesOutside(reading, "a link that cannot be read")),
    Effect.filterOrFail(
      (target) => !insideProc(resolve(dirname(path), target)),
      () => namesOutside(reading, "a link into /proc"),
    ),
    Effect.andThen(
      reading.fileSystem
        .realPath(path)
        .pipe(
          Effect.mapError(() =>
            namesOutside(reading, "a link that leads nowhere"),
          ),
        ),
    ),
    Effect.filterOrFail(
      (end) => isInside(reading.root, end),
      () => namesOutside(reading, "which resolves outside the worktree"),
    ),
  );

/**
 * The absolute path an argument names in the worktree. A path through `..` or
 * into `/proc` fails the review: the sandbox resolves such a path to something
 * other than what the Node reads.
 */
const namedPath = (
  reading: Reading,
): Effect.Effect<string, NodeRuntimeError> => {
  const { argument, role, root } = reading;
  if (argument.split("/").includes(".."))
    return Effect.fail(namesOutside(reading, "a path that goes through .."));
  const path = resolve(root, argument);
  return insideProc(path)
    ? Effect.fail(
        refused(
          `The Project ${role} command names ${JSON.stringify(argument)}, a /proc path: inside the sandbox the path is not the file the Node confirms. ${WRAP_IT}`,
        ),
      )
    : Effect.succeed(path);
};

/**
 * Fails when an argument after the program is an absolute path to a regular
 * file outside the worktree. The command would run or read that file, and the
 * digest covers none of it: a decoy in the worktree could stand in for it.
 */
const refuseFileOutside = (
  reading: Reading,
  named: string,
): Effect.Effect<Option.Option<string>, NodeRuntimeError> =>
  reading.fileSystem.realPath(named).pipe(
    Effect.flatMap(pathKind),
    Effect.catch(() => Effect.succeed("missing" as const)),
    Effect.flatMap((kind) =>
      kind === "file"
        ? Effect.fail(
            namesOutside(
              reading,
              "a file outside the worktree, which a confirmation does not cover",
            ),
          )
        : Effect.succeed(Option.none<string>()),
    ),
  );

/**
 * The regular file a path names in the worktree, after its links, or none
 * when the path names no file (a flag, a word, a directory, a system tool by
 * its absolute path as the program). A path through a link that leaves the
 * worktree fails, and so does an absolute path to a file outside it that is
 * not the program.
 */
const resolvedFile = Effect.fn("SessionWorktree.resolvedFile")(function* (
  reading: Reading,
  path: string,
) {
  if (path === reading.root) return Option.none<string>();
  const folder = yield* realFolder(reading, dirname(path));
  if (Option.isNone(folder)) return Option.none<string>();
  if (!isInside(reading.root, folder.value)) {
    if (!isAbsolute(reading.argument))
      return yield* Effect.fail(
        namesOutside(reading, "a path through a link that leaves the worktree"),
      );
    return reading.program
      ? Option.none<string>()
      : yield* refuseFileOutside(reading, join(folder.value, basename(path)));
  }
  const named = join(folder.value, basename(path));
  const kind = yield* pathKind(named);
  if (kind !== "file" && kind !== "symlink") return Option.none<string>();
  const file = kind === "symlink" ? yield* linkEnd(reading, named) : named;
  // A link to a folder names no file.
  return (yield* pathKind(file)) === "file"
    ? Option.some(file)
    : Option.none<string>();
});

/** The file one command argument names inside the worktree, with the content it resolves to. */
const namedFile = Effect.fn("SessionWorktree.namedFile")(function* (
  reading: Reading,
) {
  const path = yield* namedPath(reading);
  const file = yield* resolvedFile(reading, path);
  if (Option.isNone(file)) return Option.none<SetupFile>();
  const sha256 = yield* digestRegularFile(
    file.value,
    sessionWorktreePolicy.maximumSetupFileBytes,
  );
  return Option.map(sha256, (value) => ({
    path: relative(reading.root, path),
    sha256: value,
  }));
});

type SetupScriptInput = {
  readonly command: readonly string[];
  /** The script a refusal names; setup when absent. */
  readonly role?: ProjectScriptRole;
  readonly rootPath: string;
};

/** The words to review: the program, then every other word once. */
const wordsOf = (command: readonly string[]) => [
  ...command.slice(0, 1).map((argument) => ({ argument, program: true })),
  ...[...new Set(command.slice(1))].map((argument) => ({
    argument,
    program: false,
  })),
];

/**
 * The script the command would run, read where it would run: each file the
 * command names inside the worktree, by the content it resolves to. A command
 * that names no such file runs text a confirmation cannot cover, so the
 * review refuses it.
 */
export const readSetupScript = Effect.fn("SessionWorktree.readSetupScript")(
  function* (fileSystem: FileSystem.FileSystem, input: SetupScriptInput) {
    const root = yield* fileSystem
      .realPath(input.rootPath)
      .pipe(Effect.mapError(() => refused("The worktree cannot be resolved.")));
    const role = input.role ?? "setup";
    const named = yield* Effect.forEach(wordsOf(input.command), (word) =>
      namedFile({ ...word, fileSystem, role, root }),
    );
    const files = named
      .flatMap(Option.toArray)
      .toSorted((left, right) => (left.path < right.path ? -1 : 1));
    if (files.length === 0)
      return yield* Effect.fail(
        refused(
          `The Project ${role} command names no script file inside the worktree, so a confirmation could not cover what it runs. ${WRAP_IT}`,
        ),
      );
    return {
      command: input.command,
      digest: hash(canonicalJson({ command: input.command, files })),
      files,
    } satisfies SetupScript;
  },
);
