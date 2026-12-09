import { randomBytes } from "node:crypto";
import { dirname } from "node:path";

import {
  NODE_SNAPSHOT_FORMAT,
  type NodeSnapshotManifest,
  nodeSnapshotManifestSchema,
} from "@maiaos/protocol";
import { Effect, FileSystem, Option, Schema, Stream } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  digestFile,
  finishSnapshotCopy,
  type PayloadDigest,
} from "../storage/database/index.js";

/**
 * A snapshot file is one line of manifest JSON, a newline, then the payload:
 * a SQLite copy of the Node's database. The manifest names the payload's size
 * and SHA-256 digest, so a reader checks the bytes before it trusts them.
 */
const MANIFEST_MAXIMUM_BYTES = 64 * 1024;
const NEWLINE = 10;
const CHUNK_BYTES = 1024 * 1024;
const SQLITE_MAGIC = "SQLite format 3\0";
const SQLITE_HEADER_BYTES = 100;
const USER_VERSION_OFFSET = 60;
const EXCLUDED = ["secret-values"] as const;
const COPY_SUFFIXES = ["", "-journal", "-shm", "-wal"] as const;

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);

const failed =
  (message: string) =>
  (error: unknown): NodeRuntimeError =>
    asNodeRuntimeError(error, "storage_failed", message);

/** The Node's connection, as the snapshot copies it. */
export type SnapshotSource = {
  readonly backUpInto: (path: string) => Effect.Effect<void, NodeRuntimeError>;
};

export type SnapshotWrite = {
  readonly createdAt: string;
  readonly nodeVersion: string;
  readonly path: string;
  readonly source: SnapshotSource;
};

/** Refuses a path that exists or whose folder does not, before it writes anything. */
const requireNewFile = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.gen(function* () {
    const exists = yield* fileSystem
      .exists(path)
      .pipe(Effect.mapError(failed("The snapshot path could not be checked.")));
    if (exists)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          `A file already exists at ${path}. A snapshot never replaces a file; name a new one.`,
        ),
      );
    const folder = yield* fileSystem.stat(dirname(path)).pipe(Effect.option);
    if (Option.isNone(folder) || folder.value.type !== "Directory")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          `The folder ${dirname(path)} does not exist on the Node's machine.`,
        ),
      );
  });

/** A private, empty file for the database copy, removed with its SQLite side files when the scope ends. */
const scopedCopyFile = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.acquireRelease(
    Effect.scoped(fileSystem.open(path, { flag: "wx", mode: 0o600 })).pipe(
      Effect.as(path),
      Effect.mapError(failed("The snapshot copy could not be created.")),
    ),
    (copy) =>
      Effect.forEach(
        COPY_SUFFIXES,
        (suffix) =>
          fileSystem
            .remove(`${copy}${suffix}`, { force: true })
            .pipe(Effect.ignore),
        { discard: true },
      ),
  );

/** Writes the manifest line, then the payload, into a file that did not exist; removes it on any failure. */
const writeSnapshotFile = (
  fileSystem: FileSystem.FileSystem,
  input: {
    readonly copy: string;
    readonly line: Uint8Array;
    readonly path: string;
  },
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fileSystem
        .open(input.path, { flag: "wx", mode: 0o600 })
        .pipe(
          Effect.mapError(failed("The snapshot file could not be created.")),
        );
      yield* Effect.gen(function* () {
        yield* file.writeAll(input.line);
        yield* fileSystem
          .stream(input.copy, { chunkSize: CHUNK_BYTES })
          .pipe(Stream.runForEach((chunk) => file.writeAll(chunk)));
        yield* file.sync;
      }).pipe(
        Effect.mapError(failed("The snapshot file could not be written.")),
        Effect.onError(() =>
          fileSystem.remove(input.path, { force: true }).pipe(Effect.ignore),
        ),
      );
    }),
  );

const manifestLine = (manifest: NodeSnapshotManifest): Uint8Array =>
  new TextEncoder().encode(
    `${JSON.stringify(nodeSnapshotManifestSchema.parse(manifest))}\n`,
  );

/**
 * Writes a snapshot of the Node's database to `path`, a file that must not
 * exist yet. SQLite's online backup copies the database into a private file
 * next to it; the copy passes the integrity check, the snapshot hashes it,
 * then writes the manifest line and the copy into `path`. The scope removes
 * the private copy whatever happens.
 */
export const writeSnapshot = (
  input: SnapshotWrite,
): Effect.Effect<
  { readonly bytes: number; readonly manifest: NodeSnapshotManifest },
  NodeRuntimeError,
  FileSystem.FileSystem
> =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      yield* requireNewFile(fileSystem, input.path);
      const copy = yield* scopedCopyFile(
        fileSystem,
        `${input.path}.${randomBytes(8).toString("hex")}.partial`,
      );
      yield* input.source.backUpInto(copy);
      const payload = yield* digestFile(fileSystem, copy, 0);
      const manifest: NodeSnapshotManifest = {
        ...(yield* finishSnapshotCopy(copy)),
        createdAt: input.createdAt,
        excluded: [...EXCLUDED],
        format: NODE_SNAPSHOT_FORMAT,
        nodeVersion: input.nodeVersion,
        payload,
      };
      const line = manifestLine(manifest);
      yield* writeSnapshotFile(fileSystem, { copy, line, path: input.path });
      return { bytes: line.length + payload.bytes, manifest };
    }),
  );

const corrupt = (message: string) =>
  makeNodeRuntimeError("storage_corrupt", message);

const notManifest = () =>
  corrupt(
    "The file's first line is not a Maia Node snapshot manifest. Check that the path names a snapshot file.",
  );

const decodeManifestLine = (line: Uint8Array) =>
  Effect.try({
    catch: notManifest,
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(line),
  }).pipe(
    Effect.flatMap((text) => Effect.mapError(decodeJson(text), notManifest)),
    Effect.flatMap((value) => {
      const decoded = nodeSnapshotManifestSchema.safeParse(value);
      return decoded.success
        ? Effect.succeed(decoded.data)
        : Effect.fail(notManifest());
    }),
  );

/** The first bytes of the file: enough for the manifest line, or the whole of a shorter file. */
const readHead = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.scoped(
    fileSystem
      .open(path, { flag: "r" })
      .pipe(
        Effect.flatMap((file) => file.readAlloc(MANIFEST_MAXIMUM_BYTES + 1)),
      ),
  ).pipe(
    Effect.map(Option.getOrElse(() => new Uint8Array())),
    Effect.mapError(failed("The snapshot file could not be read.")),
  );

/** The SQLite header of the payload, which names the schema version at byte 60. */
const readPayloadHeader = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  offset: number,
) =>
  fileSystem.stream(path, { bytesToRead: SQLITE_HEADER_BYTES, offset }).pipe(
    Stream.runCollect,
    Effect.map((chunks) => Buffer.concat([...chunks])),
    Effect.mapError(failed("The snapshot file could not be read.")),
  );

const headerSchemaVersion = (header: Buffer): number | undefined =>
  header.length === SQLITE_HEADER_BYTES &&
  header.subarray(0, SQLITE_MAGIC.length).toString("latin1") === SQLITE_MAGIC
    ? header.readUInt32BE(USER_VERSION_OFFSET)
    : undefined;

/** Refuses a missing path and anything but a regular file. */
const requireFile = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.gen(function* () {
    const info = yield* fileSystem
      .stat(path)
      .pipe(
        Effect.mapError(() =>
          makeNodeRuntimeError(
            "resource_not_found",
            `No snapshot file at ${path} on the Node's machine.`,
          ),
        ),
      );
    if (info.type !== "File")
      return yield* Effect.fail(
        makeNodeRuntimeError("path_invalid", `${path} is not a regular file.`),
      );
  });

/** A snapshot file's decoded manifest and the offset where its payload starts. */
export type SnapshotHead = {
  readonly manifest: NodeSnapshotManifest;
  readonly offset: number;
};

/**
 * Reads a snapshot file's manifest line without hashing its payload. It
 * refuses a missing path, anything but a regular file and a first line that
 * is not a manifest.
 */
export const readSnapshotHead = (
  path: string,
): Effect.Effect<SnapshotHead, NodeRuntimeError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* requireFile(fileSystem, path);
    const head = yield* readHead(fileSystem, path);
    const newline = head.indexOf(NEWLINE);
    if (newline < 0)
      return yield* Effect.fail(
        corrupt(
          "The file is not a Maia Node snapshot: its first 64 KiB hold no manifest line.",
        ),
      );
    const manifest = yield* decodeManifestLine(head.subarray(0, newline));
    return { manifest, offset: newline + 1 };
  });

/**
 * Refuses payload bytes whose size or digest differs from the manifest, or
 * whose SQLite header at `path` and `offset` lacks its schema version.
 */
export const requirePayload = (
  { manifest, offset }: SnapshotHead,
  { actual, path }: { readonly actual: PayloadDigest; readonly path: string },
): Effect.Effect<void, NodeRuntimeError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const expected = manifest.payload;
    if (actual.bytes !== expected.bytes || actual.digest !== expected.digest)
      return yield* Effect.fail(
        corrupt(
          `The snapshot does not match its digest ${expected.digest}: its payload holds ${String(actual.bytes)} of the ${String(expected.bytes)} bytes the manifest names and hashes to ${actual.digest}. Someone truncated or changed the file; take a new snapshot.`,
        ),
      );
    const fileSystem = yield* FileSystem.FileSystem;
    const header = yield* readPayloadHeader(fileSystem, path, offset);
    if (headerSchemaVersion(header) !== manifest.schemaVersion)
      return yield* Effect.fail(
        corrupt(
          `The snapshot payload with digest ${expected.digest} is not a Maia database of schema version ${String(manifest.schemaVersion)}, as its manifest says.`,
        ),
      );
  });

/**
 * Reads and checks a snapshot file without writing a byte: the manifest line
 * must decode, the payload must hold the bytes and digest the manifest names,
 * and its SQLite header must carry the manifest's schema version. Every
 * refusal after the manifest names the digest it expected. It answers the
 * manifest and the offset where the payload starts.
 */
export const checkSnapshot = (
  path: string,
): Effect.Effect<SnapshotHead, NodeRuntimeError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const read = yield* readSnapshotHead(path);
    const actual = yield* digestFile(
      yield* FileSystem.FileSystem,
      path,
      read.offset,
    );
    yield* requirePayload(read, { actual, path });
    return read;
  });

/** The manifest of a checked snapshot file; see `checkSnapshot`. */
export const readSnapshot = (
  path: string,
): Effect.Effect<
  NodeSnapshotManifest,
  NodeRuntimeError,
  FileSystem.FileSystem
> => Effect.map(checkSnapshot(path), ({ manifest }) => manifest);
