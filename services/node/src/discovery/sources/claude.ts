import { join } from "node:path";

import {
  getSessionInfo,
  getSessionMessages,
  listSessions,
  type SDKSessionInfo,
  type SessionMessage,
} from "@anthropic-ai/claude-agent-sdk";
import {
  Effect,
  type FileSystem,
  Option,
  type PlatformError,
  Schema,
} from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  cutWindow,
  follows,
  type ListingWindow,
  type Position,
} from "./window.js";

/**
 * Claude Code sessions through the Agent SDK, which reads the config root
 * named by `CLAUDE_CONFIG_DIR` or `~/.claude`. The SDK parses the head and
 * tail of each transcript in memory; Maia keeps metadata alone unless a caller
 * asks for content fields.
 */
/** Most Claude sessions one listing keeps; a larger window reports `truncated`. */
export const MAXIMUM_CLAUDE_SESSIONS = 3000;
export const CLAUDE_LISTING_PAGE = 500;
/** Rows read per listing, kept or skipped: a resume deeper than this ends truncated. */
export const MAXIMUM_CLAUDE_RAW_ROWS = 10_000;

export type ClaudeSessionListing = {
  /** Set when the window held more sessions than one listing keeps; see `Cut`. */
  readonly resumeAfter?: Position;
  readonly sessions: readonly SDKSessionInfo[];
};

export type ClaudeSessionStore = {
  readonly info: (
    sessionId: string,
  ) => Effect.Effect<SDKSessionInfo | undefined, NodeRuntimeError>;
  /**
   * The newest sessions in the window, headless and SDK-driven ones included:
   * a session started in the background is as real as one started by hand.
   * Maia's own Sessions leave the listing by their recorded native IDs.
   */
  readonly list: (
    window: ListingWindow,
  ) => Effect.Effect<ClaudeSessionListing, NodeRuntimeError>;
  readonly messages: (
    sessionId: string,
    page: { readonly limit: number; readonly offset: number },
  ) => Effect.Effect<readonly SessionMessage[], NodeRuntimeError>;
};

const unavailable = (message: string) => () =>
  makeNodeRuntimeError("repository_unavailable", message, true);

/**
 * One SDK read of the newest `limit` sessions. The SDK parses every session
 * up to `offset + limit` on each call, so a listing never pages with offsets:
 * that reparses the earlier sessions on every call.
 */
const listNewest = (limit: number) =>
  Effect.tryPromise({
    catch: unavailable("Claude Code sessions could not be listed."),
    try: () => listSessions({ includeProgrammatic: true, limit }),
  });

const inWindow = (window: ListingWindow, session: SDKSessionInfo) =>
  session.lastModified >= window.since &&
  follows(window.after, session.lastModified, window.keyOf(session.sessionId));

const toListing = (
  window: ListingWindow,
  rows: readonly SDKSessionInfo[],
  limit: number,
): ClaudeSessionListing => {
  const recent = rows.filter((session) => session.lastModified >= window.since);
  const cut = cutWindow(
    recent.filter((session) => inWindow(window, session)),
    {
      limit: MAXIMUM_CLAUDE_SESSIONS,
      more: rows.length === limit && recent.length === rows.length,
      positionOf: (session) => ({
        key: window.keyOf(session.sessionId),
        time: session.lastModified,
      }),
    },
  );
  return {
    sessions: cut.kept,
    ...(cut.resumeAfter === undefined ? {} : { resumeAfter: cut.resumeAfter }),
  };
};

/**
 * Reads the newest sessions in the window with at most two SDK calls: a first
 * page, and, when the window reaches past it, one read of the whole raw
 * budget. That is about 10.5k parse attempts per listing, whatever the
 * cursor: the SDK parses in batches, and rejected rows count too.
 */
const readWindow = (
  window: ListingWindow,
): Effect.Effect<ClaudeSessionListing, NodeRuntimeError> =>
  listNewest(CLAUDE_LISTING_PAGE).pipe(
    Effect.flatMap((page) =>
      page.length === CLAUDE_LISTING_PAGE &&
      page.every((session) => session.lastModified >= window.since)
        ? listNewest(MAXIMUM_CLAUDE_RAW_ROWS).pipe(
            Effect.map((rows) =>
              toListing(window, rows, MAXIMUM_CLAUDE_RAW_ROWS),
            ),
          )
        : Effect.succeed(toListing(window, page, CLAUDE_LISTING_PAGE)),
    ),
  );

/** Lifts the three SDK reads into Effect; nothing else in Maia calls them. */
export const sdkClaudeSessionStore: ClaudeSessionStore = {
  info: (sessionId) =>
    Effect.tryPromise({
      catch: unavailable("The Claude Code session could not be read."),
      try: () => getSessionInfo(sessionId),
    }),
  list: readWindow,
  messages: (sessionId, page) =>
    Effect.tryPromise({
      catch: unavailable("The Claude Code session history could not be read."),
      try: () => getSessionMessages(sessionId, page),
    }),
};

const MAXIMUM_PID_RECORDS = 512;
const MAXIMUM_PID_RECORD_BYTES = 64 * 1024;
const pidRecordName = /^[1-9]\d{0,9}\.json$/u;
const pidRecordSchema = Schema.fromJsonString(
  Schema.Struct({ sessionId: Schema.String }),
);
const decodePidRecord = Schema.decodeUnknownOption(pidRecordSchema);

/** What the pid records say; `complete` is false when Maia failed to read one. */
export type ClaudeLiveSessions = {
  readonly complete: boolean;
  readonly live: ReadonlySet<string>;
  /** The process IDs of each live session's records, for an observed-process check. */
  readonly processIds: ReadonlyMap<string, readonly number[]>;
};

type PidRecord = {
  readonly processId?: number;
  readonly readable: boolean;
  readonly sessionId?: string;
};

const notFound = (error: PlatformError.PlatformError) =>
  error.reason._tag === "NotFound";

/** A record that vanished during the read belongs to a process that ended. */
const readPidRecord = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  processId: number,
): Effect.Effect<PidRecord> =>
  Effect.gen(function* () {
    const info = yield* fileSystem.stat(path);
    if (info.type !== "File" || Number(info.size) > MAXIMUM_PID_RECORD_BYTES)
      return { readable: false };
    const record = decodePidRecord(yield* fileSystem.readFileString(path));
    return Option.isNone(record)
      ? { readable: false }
      : { processId, readable: true, sessionId: record.value.sessionId };
  }).pipe(
    Effect.catch((error) => Effect.succeed({ readable: notFound(error) })),
  );

const readRecordNames = (
  fileSystem: FileSystem.FileSystem,
  directory: string,
) =>
  fileSystem.readDirectory(directory).pipe(
    Effect.map((names) => ({ names, readable: true })),
    Effect.catch((error) =>
      Effect.succeed({ names: [], readable: notFound(error) }),
    ),
  );

const processIdsOf = (
  records: readonly PidRecord[],
): ReadonlyMap<string, readonly number[]> => {
  const bySession = new Map<string, number[]>();
  records.forEach(({ processId, sessionId }) => {
    if (sessionId === undefined || processId === undefined) return;
    bySession.set(sessionId, [...(bySession.get(sessionId) ?? []), processId]);
  });
  return bySession;
};

/**
 * Session IDs a running Claude Code process registered: the exact file
 * `<config root>/sessions/<pid>.json`, which Claude deletes on exit. Maia
 * reads no other file there. A record a crash left behind reads as live, and
 * a record Maia cannot read leaves liveness unknown: both refuse adoption
 * rather than risk a second resume.
 */
export const readLiveClaudeSessions = (
  fileSystem: FileSystem.FileSystem,
  configRoot: string,
): Effect.Effect<ClaudeLiveSessions> =>
  Effect.gen(function* () {
    const directory = join(configRoot, "sessions");
    const listing = yield* readRecordNames(fileSystem, directory);
    const names = listing.names.filter((name) => pidRecordName.test(name));
    const records = yield* Effect.forEach(
      names.slice(0, MAXIMUM_PID_RECORDS),
      (name) =>
        readPidRecord(fileSystem, join(directory, name), Number.parseInt(name)),
      { concurrency: 8 },
    );
    return {
      complete:
        listing.readable &&
        names.length <= MAXIMUM_PID_RECORDS &&
        records.every((record) => record.readable),
      live: new Set(
        records.flatMap((record) =>
          record.sessionId === undefined ? [] : [record.sessionId],
        ),
      ),
      processIds: processIdsOf(records),
    };
  });

/** The SDK's own config-root rule, so liveness reads the root it lists. */
export const claudeConfigRoot = (
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined => {
  const explicit = environment.CLAUDE_CONFIG_DIR;
  if (explicit !== undefined && explicit.length > 0) return explicit;
  const home = environment.HOME;
  return home === undefined || home.length === 0
    ? undefined
    : join(home, ".claude");
};
