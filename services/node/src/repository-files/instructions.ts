import { basename, join, relative, sep } from "node:path";

import { Effect, type FileSystem, Option } from "effect";

import { readRepositoryFile, realRootOf, within } from "./files.js";

/** The most bytes of instruction files one launch carries, Codex's own default for `AGENTS.md`. */
export const MAX_REPOSITORY_INSTRUCTION_BYTES = 32 * 1024;

/** The files a worker reads: Claude loads neither itself under Maia's worker profile. */
export const WORKER_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

/** The file a host-authority Session reads: Claude's own project loading reads `CLAUDE.md` there. */
export const HOST_INSTRUCTION_FILES = ["AGENTS.md"] as const;

/** The folders from the root down to the start folder, root first; the root alone for a start outside it. */
export const foldersDown = (root: string, start: string): readonly string[] =>
  within(root, start)
    ? relative(root, start)
        .split(sep)
        .filter((part) => part !== "")
        .reduce<readonly string[]>(
          (folders, part) => [...folders, join(folders.at(-1) ?? root, part)],
          [root],
        )
    : [root];

type Found = {
  readonly bytes: Uint8Array;
  readonly path: string;
  readonly real: string;
};

/** Each file once, the first time its real path comes up. */
const distinct = (found: readonly Found[]): readonly Found[] =>
  found.filter(
    ({ real }, index) =>
      found.findIndex((file) => file.real === real) === index,
  );

/** Each file's text under its name, until the byte budget ends; the last one cut short. */
const joined = (
  root: string,
  found: readonly Found[],
): Option.Option<string> => {
  const { parts } = found.reduce<{
    readonly left: number;
    readonly parts: readonly string[];
  }>(
    ({ left, parts: kept }, { bytes, path }) => {
      // A fresh streaming decoder drops a character the budget cuts in two.
      const text = new TextDecoder()
        .decode(bytes.subarray(0, Math.max(left, 0)), { stream: true })
        .trim();
      return {
        left: left - bytes.byteLength,
        parts:
          text === ""
            ? kept
            : [
                ...kept,
                `Instructions from the repository's ${relative(root, path)}:\n\n${text}`,
              ],
      };
    },
    { left: MAX_REPOSITORY_INSTRUCTION_BYTES, parts: [] },
  );
  return parts.length === 0 ? Option.none() : Option.some(parts.join("\n\n"));
};

/** Every one of `names` in every folder from the root down to `start`, as read; a link reaches another of `names` in the root alone. */
const readEach = (
  files: FileSystem.FileSystem,
  {
    names,
    realRoot,
  }: { readonly names: readonly string[]; readonly realRoot: string },
  paths: readonly string[],
): Effect.Effect<readonly Found[]> =>
  Effect.forEach(paths, (path) =>
    readRepositoryFile(
      files,
      (real) => within(realRoot, real) && names.includes(basename(real)),
      path,
    ).pipe(Effect.map(Option.map((file) => ({ ...file, path })))),
  ).pipe(Effect.map((read) => read.flatMap((file) => Option.toArray(file))));

/**
 * The repository's own instruction files for a Session that starts in
 * `start` inside `root`: each of `names` in each folder from the root down
 * to the start folder, as Codex reads `AGENTS.md`, at most 32 KiB in all. A
 * link counts when it leads to another of `names` in the root, and a file
 * two links reach comes once. None when no file holds text.
 */
export const readRepositoryInstructions = (
  files: FileSystem.FileSystem,
  {
    names,
    root,
    start,
  }: {
    readonly names: readonly string[];
    readonly root: string;
    readonly start: string;
  },
): Effect.Effect<Option.Option<string>> =>
  realRootOf(files, root).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(Option.none<string>()),
        onSome: (realRoot) =>
          readEach(
            files,
            { names, realRoot },
            foldersDown(root, start).flatMap((folder) =>
              names.map((name) => join(folder, name)),
            ),
          ).pipe(Effect.map((found) => joined(root, distinct(found)))),
      }),
    ),
    Effect.withSpan("RepositoryFiles.readInstructions"),
  );
