import { Effect } from "effect";

import { RemoteInstallError } from "../../install/index.js";

/** The expanded size and entry count the packaging policy allows. */
export const DEFAULT_LIMITS = {
  maximumBytes: 256 * 1024 * 1024,
  maximumEntries: 4096,
} as const;

export type ArchiveLimits = {
  readonly maximumBytes: number;
  readonly maximumEntries: number;
  /**
   * Turns the symbolic-link rule on and caps the links the archive may hold.
   * Absent, a link fails the archive, as for an npm package.
   */
  readonly maximumLinks?: number;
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

export type ArchiveEntry = {
  readonly data: Uint8Array;
  readonly directory: boolean;
  readonly executable: boolean;
  /** The target of a symbolic link as the archive wrote it; absent for a file or a directory. */
  readonly link?: string;
  /** Relative to the package root; empty for the root itself. */
  readonly path: string;
};

type Header = {
  readonly link: string;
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
  /** A link target a preceding extended header gave to the next entry. */
  readonly linkOverride?: string;
  readonly offset: number;
  /** A path a preceding extended header gave to the next entry. */
  readonly override?: string;
};

export const refuse = (message: string) =>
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
    link: textAt(block, 157, 100),
    mode,
    path: prefix === "" ? name : `${prefix}/${name}`,
    size,
    type: String.fromCodePoint(block[156] ?? 0),
  };
};

const SPACE = 32;

const BACKSLASH = 92;

const DELETE = 127;

/** The first byte value outside ASCII. */
export const NON_ASCII = 0x80;

export const safeSegment = (segment: string): boolean =>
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

const addEntry = (cursor: Cursor, item: Item, link?: string) => {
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
    ...(link === undefined ? {} : { link }),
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

/**
 * Handles an extended header: it names the next entry's path and may carry
 * nothing that moves data. It carries a link target when the link rule is on,
 * and `applyEntry` then takes that target for a symbolic link alone.
 */
const applyExtended = (
  cursor: Cursor,
  data: Uint8Array,
  limits: ArchiveLimits,
) => {
  const records = metadataOf(data);
  const path = records?.find(([key]) => key === "path")?.[1];
  const link = records?.find(([key]) => key === "linkpath")?.[1];
  return records === undefined ||
    records.some(([key]) => key === "size") ||
    (link !== undefined && limits.maximumLinks === undefined)
    ? unsupportedHeader()
    : Effect.succeed({
        ...cursor,
        ...(path === undefined ? {} : { override: path }),
        ...(link === undefined ? {} : { linkOverride: link }),
      });
};

/**
 * Applies one entry. Regular files, directories and extended headers pass; a
 * symbolic link passes when the link rule is on, and every other type fails.
 * A link target an extended header gave to any other entry fails too.
 */
const applyEntry = (cursor: Cursor, item: Item, limits: ArchiveLimits) => {
  const { link, type } = item.header;
  if (type === "g") return applyGlobal(cursor, item.data);
  if (type === "x") return applyExtended(cursor, item.data, limits);
  if (type === "2" && limits.maximumLinks !== undefined) {
    return addEntry(cursor, item, cursor.linkOverride ?? link).pipe(
      Effect.map(withoutOverride),
    );
  }
  if (cursor.linkOverride !== undefined) {
    return Effect.fail(
      refuse("The archive gives a link target to an entry that is no link."),
    );
  }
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
    limits,
  );
};

export const walk = (
  tar: Buffer,
  cursor: Cursor,
  limits: ArchiveLimits,
): Effect.Effect<readonly ArchiveEntry[], RemoteInstallError> =>
  step(tar, cursor, limits).pipe(
    Effect.flatMap((next) =>
      next.done ? Effect.succeed(next.entries) : walk(tar, next, limits),
    ),
  );
