import { basename, dirname, join, resolve } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { readFileNoFollow } from "@maiaos/sdk/node/effect";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { cell } from "../../command-line/emit/index.js";
import { CliArgumentError } from "../../command-line/input/index.js";

import {
  type ImportRefusal,
  type MappedRoutine,
  mapRoutineFile,
  parseRoutineFile,
  refusal,
} from "./portable.js";

/** Largest routine or prompt file `routine import` reads. */
export const MAX_FILE_BYTES = 64 * 1024;
/** Most routine files one import takes. */
export const MAX_FILES = 50;
const EXTENSION = ".json";
const UNREADABLE = "unreadable" as const;
const LINKED = "linked" as const;

type PromptFailure = typeof LINKED | typeof UNREADABLE;

/**
 * The UTF-8 text of the regular file at a path, read once without following a
 * link there. With `single`, a file that has a second hard link fails as
 * `LINKED`, the rule of the local credential read.
 */
const readText = (
  path: string,
  single = false,
): Effect.Effect<string, PromptFailure> =>
  readFileNoFollow({
    check: ({ nlink }) =>
      single && nlink !== 1n ? Effect.fail(LINKED) : Effect.void,
    decode: (bytes) =>
      Effect.try({
        catch: () => UNREADABLE,
        try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      }),
    fail: (): PromptFailure => UNREADABLE,
    maxBytes: MAX_FILE_BYTES,
    path,
  });

/**
 * The `.json` files of a folder in name order. One that is a symbolic link is
 * a usage error: the import follows a link at a routine file the operator
 * names, and at no file of a folder.
 */
const listed = (fs: FileSystem.FileSystem, folder: string) =>
  Effect.gen(function* () {
    const files = (yield* fs.readDirectory(folder))
      .filter((name) => name.endsWith(EXTENSION))
      .sort()
      .map((name) => join(folder, name));
    const links = yield* Effect.forEach(files, (file) =>
      Effect.isSuccess(fs.readLink(file)),
    );
    const linked = files[links.indexOf(true)];
    if (linked === undefined) return files;
    return yield* Effect.fail(
      new CliArgumentError(
        `'${cell(linked)}' is a symbolic link; a folder import follows no link. Name the file itself to import it.`,
      ),
    );
  });

const filesOf = (
  path: string,
): Effect.Effect<readonly string[], CliArgumentError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type === "Directory") return yield* listed(fs, path);
    if (info.type === "File" && path.endsWith(EXTENSION)) return [path];
    return yield* Effect.fail(UNREADABLE);
  }).pipe(
    Effect.catch((error) =>
      Effect.fail(
        error instanceof CliArgumentError
          ? error
          : new CliArgumentError(
              `'${cell(path)}' must be a routine ${EXTENSION} file or a folder of them.`,
            ),
      ),
    ),
    Effect.provide(NodeFileSystem.layer),
  );

/**
 * The routine files the paths name: a file as given, a folder's `.json` files
 * in name order, each once. A path that is neither, no file, or more than
 * `MAX_FILES` is a usage error.
 */
export const routineFiles = (
  paths: readonly string[],
  cwd: string,
): Effect.Effect<readonly string[], CliArgumentError> =>
  Effect.forEach(paths, (path) => filesOf(resolve(cwd, path))).pipe(
    Effect.map((groups) => [...new Set(groups.flat())]),
    Effect.filterOrFail(
      (files) => files.length > 0,
      () => new CliArgumentError("No routine .json files found."),
    ),
    Effect.filterOrFail(
      (files) => files.length <= MAX_FILES,
      () =>
        new CliArgumentError(
          `An import takes at most ${String(MAX_FILES)} routine files; split it.`,
        ),
    ),
  );

/** A folder the operator's own paths name, and the names under it that lead to a prompt file. */
type PromptPlace = readonly [root: string, ...names: string[]];

/** Where a prompt file may be: `--prompts`, then `../prompts`, then beside the routine file. */
const promptPlaces = (
  routinePath: string,
  promptFile: string,
  prompts: string | undefined,
): readonly PromptPlace[] => [
  ...(prompts === undefined ? [] : [[prompts, promptFile] as const]),
  [join(dirname(routinePath), ".."), "prompts", promptFile],
  [dirname(routinePath), promptFile],
];

/**
 * The prompt file of one place. The root resolves to its real path first, and
 * a symbolic link at any name below that root fails as `LINKED`, as does a
 * prompt file with a second hard link. The open itself refuses a link at the
 * file. The check of the `prompts` folder and that open are two steps, so the
 * open follows a folder that someone swaps for a link between them: closing
 * that gap needs an open relative to a folder handle (`openat`), which Node
 * lacks.
 */
const readPrompt = ([root, ...names]: PromptPlace): Effect.Effect<
  string,
  PromptFailure,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const real = yield* Effect.mapError(fs.realPath(root), () => UNREADABLE);
    const links = yield* Effect.forEach(names, (_, index) =>
      Effect.isSuccess(fs.readLink(join(real, ...names.slice(0, index + 1)))),
    );
    if (links.includes(true)) return yield* Effect.fail(LINKED);
    return yield* readText(join(real, ...names), true);
  });

/** The first place whose prompt file reads; a linked one ends the search. */
const firstReadable = (
  places: readonly PromptPlace[],
): Effect.Effect<string, PromptFailure, FileSystem.FileSystem> =>
  places.reduce<Effect.Effect<string, PromptFailure, FileSystem.FileSystem>>(
    (attempt, place) =>
      Effect.catch(attempt, (error) =>
        error === LINKED ? Effect.fail(error) : readPrompt(place),
      ),
    Effect.fail(UNREADABLE),
  );

/** Why no place gave the prompt file, as the refusal of its routine file. */
const promptRefusal = (promptFile: string, error: PromptFailure) =>
  error === LINKED
    ? refusal(
        "prompt_link",
        `The prompt file ${cell(promptFile)} or its prompts folder is a link; the import follows no link.`,
      )
    : refusal(
        "prompt_missing",
        `The prompt file ${cell(promptFile)} is not in --prompts, in ../prompts or beside the routine file.`,
      );

/** What maps a routine file: the Project, and the optional Connection and absolute prompt folder. */
export type FileOptions = {
  readonly connectionId?: string;
  readonly projectId: string;
  readonly prompts?: string;
};

/**
 * Reads one routine file and its prompt file, and maps them onto a create
 * input. The file's `key_file` and `base_url` are never opened or used.
 */
export const mapFile = (
  path: string,
  { connectionId, projectId, prompts }: FileOptions,
): Effect.Effect<MappedRoutine, ImportRefusal> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* Effect.flatMap(fs.realPath(path), readText).pipe(
      Effect.catch(() =>
        refusal(
          "file_invalid",
          `The file must be UTF-8 text of at most ${String(MAX_FILE_BYTES)} bytes.`,
        ),
      ),
    );
    const file = yield* parseRoutineFile(text, basename(path, EXTENSION));
    const body = yield* firstReadable(
      promptPlaces(path, file.promptFile, prompts),
    ).pipe(Effect.catch((error) => promptRefusal(file.promptFile, error)));
    return yield* mapRoutineFile(file, body, {
      ...(connectionId === undefined ? {} : { connectionId }),
      projectId,
    });
  }).pipe(Effect.provide(NodeFileSystem.layer));
