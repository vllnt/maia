import { basename, dirname, join, resolve } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { cell } from "../command-line/emit/index.js";
import { CliArgumentError } from "../command-line/input/index.js";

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

const readText = (
  path: string,
): Effect.Effect<string, typeof UNREADABLE, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type !== "File" || Number(info.size) > MAX_FILE_BYTES)
      return yield* Effect.fail(UNREADABLE);
    const bytes = yield* fs.readFile(path);
    return yield* Effect.try({
      catch: () => UNREADABLE,
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    });
  }).pipe(Effect.catch(() => Effect.fail(UNREADABLE)));

const filesOf = (
  path: string,
): Effect.Effect<readonly string[], CliArgumentError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type === "Directory")
      return (yield* fs.readDirectory(path))
        .filter((name) => name.endsWith(EXTENSION))
        .sort()
        .map((name) => join(path, name));
    if (info.type === "File" && path.endsWith(EXTENSION)) return [path];
    return yield* Effect.fail(UNREADABLE);
  }).pipe(
    Effect.catch(() =>
      Effect.fail(
        new CliArgumentError(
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

/** Where a prompt file may be: `--prompts`, then `../prompts`, then beside the routine file. */
const promptPaths = (
  routinePath: string,
  promptFile: string,
  prompts: string | undefined,
): readonly string[] => [
  ...(prompts === undefined ? [] : [join(prompts, promptFile)]),
  join(dirname(routinePath), "..", "prompts", promptFile),
  join(dirname(routinePath), promptFile),
];

/** The first of the paths that reads as a prompt file. */
const firstReadable = (
  paths: readonly string[],
): Effect.Effect<string, typeof UNREADABLE, FileSystem.FileSystem> =>
  paths.reduce<Effect.Effect<string, typeof UNREADABLE, FileSystem.FileSystem>>(
    (attempt, path) => Effect.catch(attempt, () => readText(path)),
    Effect.fail(UNREADABLE),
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
    const text = yield* readText(path).pipe(
      Effect.catch(() =>
        refusal(
          "file_invalid",
          `The file must be UTF-8 text of at most ${String(MAX_FILE_BYTES)} bytes.`,
        ),
      ),
    );
    const file = yield* parseRoutineFile(text, basename(path, EXTENSION));
    const body = yield* firstReadable(
      promptPaths(path, file.promptFile, prompts),
    ).pipe(
      Effect.catch(() =>
        refusal(
          "prompt_missing",
          `The prompt file ${cell(file.promptFile)} is not in --prompts, in ../prompts or beside the routine file.`,
        ),
      ),
    );
    return yield* mapRoutineFile(file, body, {
      ...(connectionId === undefined ? {} : { connectionId }),
      projectId,
    });
  }).pipe(Effect.provide(NodeFileSystem.layer));
