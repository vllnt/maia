import { createHash } from "node:crypto";
import { basename } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  MAX_PROJECT_KNOWLEDGE_BYTES,
  MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILE_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILES,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { PlatformError } from "effect/PlatformError";

import { CliArgumentError } from "../command-line/input/index.js";

/** One file to store: its place in the Project's set and its bytes. */
export type KnowledgeSource = {
  readonly bytes: Uint8Array;
  readonly path: string;
};

/** One piece of a source: where it starts and the bytes it holds. */
export type KnowledgeChunk = {
  readonly bytes: Uint8Array;
  readonly offset: number;
  readonly path: string;
};

type Entry = { readonly disk: string; readonly stored: string };

/**
 * Entries, files and folders alike, one add visits before the CLI refuses. It
 * ends a walk through a link loop or a tree of endless size and protects this process
 * alone: the Node owns the caps of the Project's set.
 */
const MAX_VISITED_ENTRIES = 4 * MAX_PROJECT_KNOWLEDGE_FILES;

const refusal = (message: string) => new CliArgumentError(message);

const unreadable = (stored: string) =>
  refusal(`The path ${stored} is not a readable file or folder.`);

/** The digest a manifest and a chunk carry: `sha256:` and 64 lowercase hex digits. */
export const sha256Of = (bytes: Uint8Array): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

type Walk = {
  readonly files: readonly (Entry & { readonly size: number })[];
  readonly queue: readonly Entry[];
  readonly totalBytes: number;
  readonly visited: number;
};

/**
 * Takes a file into the walk, or refuses it past a cap. The caps are the
 * SDK's, so a refusal names the same limit the Node would; each protects this
 * process before it reads what the Node would refuse.
 */
const withFile = (
  walk: Walk,
  entry: Entry,
  size: number,
): Effect.Effect<Walk, CliArgumentError> => {
  if (size > MAX_PROJECT_KNOWLEDGE_FILE_BYTES)
    return Effect.fail(
      refusal(
        `The file ${entry.stored} is ${String(size)} bytes, over the per-file cap of ${String(MAX_PROJECT_KNOWLEDGE_FILE_BYTES)} bytes (1 MiB).`,
      ),
    );
  if (walk.files.length >= MAX_PROJECT_KNOWLEDGE_FILES)
    return Effect.fail(
      refusal(
        `The add holds more than ${String(MAX_PROJECT_KNOWLEDGE_FILES)} files, over the cap of ${String(MAX_PROJECT_KNOWLEDGE_FILES)} files.`,
      ),
    );
  if (walk.totalBytes + size > MAX_PROJECT_KNOWLEDGE_BYTES)
    return Effect.fail(
      refusal(
        `The add holds more than ${String(MAX_PROJECT_KNOWLEDGE_BYTES)} bytes, over the per-Project cap of ${String(MAX_PROJECT_KNOWLEDGE_BYTES)} bytes (16 MiB).`,
      ),
    );
  return Effect.succeed({
    ...walk,
    files: [...walk.files, { ...entry, size }],
    totalBytes: walk.totalBytes + size,
  });
};

const childrenOf = (entry: Entry, names: readonly string[]): readonly Entry[] =>
  names.map((name) => ({
    disk: `${entry.disk}/${name}`,
    stored: `${entry.stored}/${name}`,
  }));

const visit = (
  walk: Walk,
  entry: Entry,
): Effect.Effect<
  Walk,
  CliArgumentError | PlatformError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    if (walk.visited >= MAX_VISITED_ENTRIES)
      return yield* refusal(
        `The add visits more than ${String(MAX_VISITED_ENTRIES)} entries; name fewer files or folders.`,
      );
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(entry.disk);
    const next = { ...walk, visited: walk.visited + 1 };
    if (info.type === "Directory") {
      const names = yield* fs.readDirectory(entry.disk);
      return {
        ...next,
        queue: [...childrenOf(entry, names), ...next.queue],
      };
    }
    if (info.type !== "File") return yield* unreadable(entry.stored);
    return yield* withFile(next, entry, Number(info.size));
  });

const walkAll = (
  walk: Walk,
): Effect.Effect<
  Walk,
  CliArgumentError | PlatformError,
  FileSystem.FileSystem
> => {
  const [entry, ...queue] = walk.queue;
  return entry === undefined
    ? Effect.succeed(walk)
    : Effect.flatMap(visit({ ...walk, queue }, entry), walkAll);
};

/**
 * Reads bytes the way the Node does: a byte order mark stays part of the text,
 * and a byte that is no UTF-8 or a NUL byte refuses, with the Node's words.
 * The CLI refuses first, so an add the Node would refuse at its commit
 * uploads nothing.
 */
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const requireText = (
  source: KnowledgeSource,
): Effect.Effect<KnowledgeSource, CliArgumentError> =>
  Effect.try({
    catch: () => refusal(`The file ${source.path} is not valid UTF-8 text.`),
    try: () => utf8.decode(source.bytes),
  }).pipe(
    Effect.flatMap((text) =>
      text.includes("\u0000")
        ? Effect.fail(
            refusal(
              `The file ${source.path} holds a NUL byte, so it is not text.`,
            ),
          )
        : Effect.succeed(source),
    ),
  );

const readSource = (
  entry: Entry,
): Effect.Effect<
  KnowledgeSource,
  CliArgumentError | PlatformError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* requireText({
      bytes: yield* fs.readFile(entry.disk),
      path: entry.stored,
    });
  });

const requireUniquePaths = (
  sources: readonly KnowledgeSource[],
): Effect.Effect<readonly KnowledgeSource[], CliArgumentError> => {
  const seen = new Set<string>();
  const repeated = sources.find(({ path }) => {
    if (seen.has(path)) return true;
    seen.add(path);
    return false;
  });
  return repeated === undefined
    ? Effect.succeed(sources)
    : Effect.fail(
        refusal(`Two files would be stored at ${repeated.path}; rename one.`),
      );
};

/**
 * The files a person names, read for one add. A file keeps its own name and a
 * folder keeps its name with each file's place inside it, so `docs/guide.md`
 * stays `docs/guide.md`. A link leads to what it names. A pipe, a socket or any
 * other entry that is no file and no folder refuses the add, so the command
 * leaves nothing out without saying so. An unreadable path is a usage error that names the
 * stored path, never the location on this machine.
 */
export const readKnowledgeSources = (
  paths: readonly string[],
): Effect.Effect<readonly KnowledgeSource[], CliArgumentError> =>
  Effect.gen(function* () {
    const walked = yield* walkAll({
      files: [],
      queue: paths.map((path) => ({
        disk: path,
        stored: basename(path),
      })),
      totalBytes: 0,
      visited: 0,
    });
    const sources = yield* Effect.forEach(walked.files, readSource);
    return yield* requireUniquePaths(sources);
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        refusal("A named file or folder does not exist or cannot be read."),
      ),
    ),
    Effect.provide(NodeFileSystem.layer),
  );

/**
 * What a preview names for each file: its place, length and digest, in path
 * order whatever order the disk listed the files in, so a second run of the
 * command names the same manifest.
 */
export const manifestOf = (sources: readonly KnowledgeSource[]) =>
  sources
    .map(({ bytes, path }) => ({
      bytes: bytes.byteLength,
      path,
      sha256: sha256Of(bytes),
    }))
    .toSorted(
      (left, right) =>
        Number(left.path > right.path) - Number(left.path < right.path),
    );

/** The pieces a file travels in, in order; an empty file has none. */
export const chunksOf = (source: KnowledgeSource): readonly KnowledgeChunk[] =>
  Array.from(
    {
      length: Math.ceil(
        source.bytes.byteLength / MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES,
      ),
    },
    (_, index) => {
      const offset = index * MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES;
      return {
        bytes: source.bytes.subarray(
          offset,
          offset + MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES,
        ),
        offset,
        path: source.path,
      };
    },
  );
