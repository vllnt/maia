import { dirname, resolve, sep } from "node:path";
import { gunzipSync } from "node:zlib";

import { Effect, FileSystem } from "effect";

import { RemoteInstallError } from "../install/index.js";

/** The expanded size and entry count the packaging policy allows. */
const DEFAULT_LIMITS = {
  maximumBytes: 256 * 1024 * 1024,
  maximumEntries: 4096,
} as const;

export type ArchiveLimits = {
  readonly maximumBytes: number;
  readonly maximumEntries: number;
};

const BLOCK = 512;
const ROOT = "package";
const UNSAFE_MODE_BITS = 0o7000;
const EXECUTABLE_BITS = 0o111;
const MAX_SEGMENT_LENGTH = 255;
/** The deepest path below `package/`, so no archive makes a tower of directories. */
const MAX_DEPTH = 64;
const MAX_METADATA_BYTES = 64 * 1024;
const MAX_METADATA_RECORDS = 64;
const NEWLINE = 10;
const RECORD_HEAD = /^([1-9][0-9]{0,5}) /u;

type ArchiveEntry = {
  readonly data: Uint8Array;
  readonly directory: boolean;
  readonly executable: boolean;
  /** Relative to the package root; empty for the root itself. */
  readonly path: string;
};

type Header = {
  readonly mode: number;
  readonly path: string;
  readonly size: number;
  readonly type: string;
};

type Cursor = {
  readonly done: boolean;
  readonly entries: readonly ArchiveEntry[];
  /** Every header read, metadata headers included. */
  readonly headers: number;
  readonly offset: number;
  /** A path a preceding extended header gave to the next entry. */
  readonly override?: string;
};

const refuse = (message: string) =>
  new RemoteInstallError({ code: "artifacts_invalid", message });

const textAt = (block: Buffer, from: number, length: number): string => {
  const field = block.subarray(from, from + length);
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? length : end).toString("utf8");
};

const octalAt = (block: Buffer, from: number, length: number) => {
  const text = textAt(block, from, length).trim();
  return /^[0-7]{1,12}$/u.test(text) ? Number.parseInt(text, 8) : undefined;
};

const checksumHolds = (block: Buffer): boolean => {
  const expected = octalAt(block, 148, 8);
  const sum = block.reduce(
    (total, byte, index) => total + (index >= 148 && index < 156 ? 0x20 : byte),
    0,
  );
  return expected === sum;
};

const readHeader = (block: Buffer): Header | undefined => {
  const mode = octalAt(block, 100, 8);
  const size = octalAt(block, 124, 12);
  if (mode === undefined || size === undefined || !checksumHolds(block)) return;
  const name = textAt(block, 0, 100);
  const prefix = textAt(block, 345, 155);
  return {
    mode,
    path: prefix === "" ? name : `${prefix}/${name}`,
    size,
    type: String.fromCodePoint(block[156] ?? 0),
  };
};

const SPACE = 32;
const BACKSLASH = 92;
const DELETE = 127;

const safeSegment = (segment: string): boolean =>
  segment !== "" &&
  segment !== "." &&
  segment !== ".." &&
  segment.length <= MAX_SEGMENT_LENGTH &&
  !Buffer.from(segment, "utf8").some(
    (byte) => byte < SPACE || byte === BACKSLASH || byte === DELETE,
  );

/** The path below `package/`, or undefined when the entry leaves the package. */
const relativePath = (path: string): string | undefined => {
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  if (trimmed === ROOT) return "";
  if (!trimmed.startsWith(`${ROOT}/`)) return;
  const relative = trimmed.slice(ROOT.length + 1);
  const segments = relative.split("/");
  return segments.length <= MAX_DEPTH && segments.every(safeSegment)
    ? relative
    : undefined;
};

type PaxRecord = readonly [key: string, value: string];

/**
 * The records of a pax extended header. Each record gives its own length
 * (`<length> <key>=<value>\n`), so a value may hold any byte; a malformed
 * header or one with more than 64 records gives undefined.
 */
const paxRecords = (
  data: Buffer,
  found: readonly PaxRecord[] = [],
): readonly PaxRecord[] | undefined => {
  if (data.length === 0) return found;
  const head = RECORD_HEAD.exec(data.subarray(0, 7).toString("latin1"));
  if (head === null || found.length >= MAX_METADATA_RECORDS) return;
  const length = Number(head[1]);
  const body = data.subarray(head[0].length, length);
  if (length > data.length || body.at(-1) !== NEWLINE) return;
  const text = body.subarray(0, -1).toString("utf8");
  const separator = text.indexOf("=");
  return separator < 1
    ? undefined
    : paxRecords(data.subarray(length), [
        ...found,
        [text.slice(0, separator), text.slice(separator + 1)],
      ]);
};

/** One entry's header and the bytes after it. */
type Item = {
  readonly data: Uint8Array;
  readonly header: Header;
};

const addEntry = (cursor: Cursor, item: Item) => {
  const { data, header } = item;
  const relative = relativePath(cursor.override ?? header.path);
  if (relative === undefined) {
    return Effect.fail(refuse("The archive holds a path outside package/."));
  }
  if ((header.mode & UNSAFE_MODE_BITS) !== 0) {
    return Effect.fail(
      refuse("The archive holds an entry with unsafe mode bits."),
    );
  }
  const entry: ArchiveEntry = {
    data,
    directory: header.type === "5",
    executable: (header.mode & EXECUTABLE_BITS) !== 0,
    path: relative,
  };
  return Effect.succeed({ ...cursor, entries: [...cursor.entries, entry] });
};

const withoutOverride = (cursor: Cursor): Cursor => ({
  done: cursor.done,
  entries: cursor.entries,
  headers: cursor.headers,
  offset: cursor.offset,
});

/** The records of a metadata header; undefined for a malformed or oversized one. */
const metadataOf = (data: Uint8Array): readonly PaxRecord[] | undefined =>
  data.length > MAX_METADATA_BYTES ? undefined : paxRecords(Buffer.from(data));

const unsupportedHeader = () =>
  Effect.fail(refuse("The archive holds an unsupported extended header."));

/** A global header carries nothing Maia reads; it still has to stay within the metadata limits. */
const applyGlobal = (cursor: Cursor, data: Uint8Array) =>
  metadataOf(data) === undefined ? unsupportedHeader() : Effect.succeed(cursor);

/** Handles an extended header: it names the next entry's path and may carry nothing that moves data. */
const applyExtended = (cursor: Cursor, data: Uint8Array) => {
  const records = metadataOf(data);
  const path = records?.find(([key]) => key === "path")?.[1];
  return records === undefined ||
    records.some(([key]) => key === "size" || key === "linkpath")
    ? unsupportedHeader()
    : Effect.succeed({
        ...cursor,
        ...(path === undefined ? {} : { override: path }),
      });
};

/** Applies one entry. Regular files, directories and extended headers pass; every other type fails. */
const applyEntry = (cursor: Cursor, item: Item) => {
  const { type } = item.header;
  if (type === "g") return applyGlobal(cursor, item.data);
  if (type === "x") return applyExtended(cursor, item.data);
  if (type === "0" || type === "\0" || type === "5") {
    return addEntry(cursor, item).pipe(Effect.map(withoutOverride));
  }
  return Effect.fail(
    refuse("The archive holds a link, device or other special entry."),
  );
};

const step = (tar: Buffer, cursor: Cursor, limits: ArchiveLimits) => {
  const block = tar.subarray(cursor.offset, cursor.offset + BLOCK);
  if (block.length < BLOCK) {
    return Effect.fail(refuse("The archive is truncated."));
  }
  if (block.every((byte) => byte === 0)) {
    return Effect.succeed({ ...cursor, done: true });
  }
  const header = readHeader(block);
  if (header === undefined) {
    return Effect.fail(refuse("The archive holds an invalid header."));
  }
  if (cursor.headers >= limits.maximumEntries) {
    return Effect.fail(refuse("The archive holds too many entries."));
  }
  const start = cursor.offset + BLOCK;
  if (start + header.size > tar.length) {
    return Effect.fail(refuse("The archive is truncated."));
  }
  const next = start + Math.ceil(header.size / BLOCK) * BLOCK;
  return applyEntry(
    { ...cursor, headers: cursor.headers + 1, offset: next },
    { data: tar.subarray(start, start + header.size), header },
  );
};

const walk = (
  tar: Buffer,
  cursor: Cursor,
  limits: ArchiveLimits,
): Effect.Effect<readonly ArchiveEntry[], RemoteInstallError> =>
  step(tar, cursor, limits).pipe(
    Effect.flatMap((next) =>
      next.done ? Effect.succeed(next.entries) : walk(tar, next, limits),
    ),
  );

type Tree = Map<string, Tree>;

/** The directory segments an entry needs: its own path for a directory, its parents for a file. */
const directorySegments = (entry: ArchiveEntry): readonly string[] => {
  const segments = entry.path === "" ? [] : entry.path.split("/");
  return entry.directory ? segments : segments.slice(0, -1);
};

/** Adds a directory path to the tree and counts the directories that are new. */
const addDirectories = (tree: Tree, segments: readonly string[]): number =>
  segments.reduce(
    (walked, segment) => {
      const known = walked.node.get(segment);
      if (known !== undefined) return { ...walked, node: known };
      const made: Tree = new Map();
      walked.node.set(segment, made);
      return { created: walked.created + 1, node: made };
    },
    { created: 0, node: tree },
  ).created;

/**
 * Entries and the parent directories they imply together stay within the
 * entry limit. The count grows entry by entry and stops at the first entry
 * that passes the limit, without listing every prefix first.
 */
const withinBudget = (
  entries: readonly ArchiveEntry[],
  limits: ArchiveLimits,
) => {
  const tree: Tree = new Map();
  const used = { count: 0 };
  const exceeded = entries.some((entry) => {
    used.count +=
      addDirectories(tree, directorySegments(entry)) +
      (entry.directory ? 0 : 1);
    return used.count > limits.maximumEntries;
  });
  return exceeded
    ? Effect.fail(refuse("The archive holds too many entries."))
    : Effect.succeed(entries);
};

/**
 * Inflates the gzip bytes, failing before the expanded size passes the
 * limit, and reads the tar entries. Anything but a regular file or a
 * directory below `package/` fails the whole archive, and so does one whose
 * entries plus implied parent directories pass the entry limit.
 */
export const readArchive = (
  compressed: Uint8Array,
  limits: ArchiveLimits = DEFAULT_LIMITS,
): Effect.Effect<readonly ArchiveEntry[], RemoteInstallError> =>
  Effect.try({
    catch: () => refuse("The archive is not a gzip file or expands too far."),
    try: () => gunzipSync(compressed, { maxOutputLength: limits.maximumBytes }),
  }).pipe(
    Effect.flatMap((tar) =>
      walk(tar, { done: false, entries: [], headers: 0, offset: 0 }, limits),
    ),
    Effect.flatMap((entries) => withinBudget(entries, limits)),
  );

const writeEntry = (root: string, entry: ArchiveEntry) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const target = resolve(root, entry.path);
    if (target !== root && !target.startsWith(`${root}${sep}`)) {
      return yield* Effect.fail(
        refuse("An archive path leaves the staging directory."),
      );
    }
    if (entry.directory) {
      return yield* fileSystem.makeDirectory(target, { recursive: true });
    }
    yield* fileSystem.makeDirectory(dirname(target), { recursive: true });
    yield* fileSystem.writeFile(target, entry.data, {
      mode: entry.executable ? 0o755 : 0o644,
    });
  });

/**
 * Writes the package a tarball holds into `destination`, which must be an
 * empty directory the caller owns. The whole archive gets checked before the
 * first write, so a refused archive writes nothing.
 */
export const unpackArchive = (
  compressed: Uint8Array,
  destination: string,
  limits: ArchiveLimits = DEFAULT_LIMITS,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const entries = yield* readArchive(compressed, limits);
    const root = resolve(destination);
    yield* fileSystem.makeDirectory(root, { recursive: true });
    yield* Effect.forEach(entries, (entry) => writeEntry(root, entry), {
      discard: true,
    });
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        refuse("Could not unpack the release into its staging directory."),
      ),
    ),
  );
