import { join } from "node:path";

import {
  getSessionInfo,
  getSessionMessages,
  listSessions,
  type SDKSessionInfo,
  type SessionMessage,
  type SessionStore,
  type SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { Connection } from "@maiaos/protocol";
import { Effect, FileSystem, Option, type PlatformError, Schema } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  cutWindow,
  follows,
  type ListingWindow,
  type Position,
} from "./listing/index.js";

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
  /** A page, or the whole native snapshot when the caller omits the limit. */
  readonly messages: (
    sessionId: string,
    page: { readonly limit?: number; readonly offset?: number },
    configRoot: ClaudeConfigRoot,
  ) => Effect.Effect<readonly SessionMessage[], NodeRuntimeError>;
};

/** The account folder a read opens: the user's own, or a Maia-managed one. */
export type ClaudeConfigRoot = Connection["configRoot"];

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

/**
 * Largest transcript a Maia-managed account's history read holds in memory.
 * The SDK skips to the last compaction of a large file in the user's own
 * folder; an account read takes the whole file, so it stops at this bound.
 */
export const MAXIMUM_ACCOUNT_TRANSCRIPT_BYTES = 64 * 1024 * 1024;

const decodeEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const isEntry = (
  value: Readonly<Record<string, unknown>>,
): value is SessionStoreEntry => typeof value.type === "string";

/** Each transcript line that parses as an entry, in order. */
const entriesOf = (text: string): SessionStoreEntry[] =>
  text.split("\n").flatMap((line) => {
    const entry = decodeEntry(line);
    return Option.isSome(entry) && isEntry(entry.value) ? [entry.value] : [];
  });

/** A path that names no file: missing, or under an entry that is no folder. */
const absent = (error: PlatformError.PlatformError) =>
  notFound(error) || error.reason._tag === "BadResource";

/**
 * `path` when it names a transcript of the account's own: a non-empty file
 * with one name and no link on its path. A symbolic or hard link reads as
 * absent, as does an empty file the SDK would skip.
 */
const ownTranscript = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.gen(function* () {
    if ((yield* fileSystem.realPath(path)) !== path) return [];
    const info = yield* fileSystem.stat(path);
    const single = Option.exists(info.nlink, (links) => links === 1n);
    return info.type === "File" && single && Number(info.size) > 0
      ? [path]
      : [];
  }).pipe(Effect.catchIf(absent, () => Effect.succeed([])));

/**
 * `<root>/projects/<project>/<id>.jsonl` in a Maia-managed account's folder.
 * Claude Code names the project folder from the working directory, so the
 * read searches every project.
 */
const findTranscript = (
  fileSystem: FileSystem.FileSystem,
  root: string,
  sessionId: string,
) =>
  Effect.gen(function* () {
    const projects = join(yield* fileSystem.realPath(root), "projects");
    const names = yield* fileSystem.readDirectory(projects);
    const found = yield* Effect.forEach(
      names.toSorted(),
      (project) =>
        ownTranscript(
          fileSystem,
          join(projects, project, `${sessionId}.jsonl`),
        ),
      { concurrency: 8 },
    );
    return Option.fromNullishOr(found.flat()[0]);
  });

/** A transcript's entries, refused past the bound before Maia reads it. */
const readTranscript = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.gen(function* () {
    const info = yield* fileSystem.stat(path);
    if (Number(info.size) > MAXIMUM_ACCOUNT_TRANSCRIPT_BYTES)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "repository_unavailable",
          "The Claude Code session history is larger than Maia reads.",
        ),
      );
    return entriesOf(yield* fileSystem.readFileString(path));
  });

/** One session's entries in an account's folder; none when the folder lacks it. */
const readAccountTranscript = (
  fileSystem: FileSystem.FileSystem,
  root: string,
  sessionId: string,
) =>
  findTranscript(fileSystem, root, sessionId).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(Option.none<SessionStoreEntry[]>()),
        onSome: (path) =>
          readTranscript(fileSystem, path).pipe(Effect.map(Option.some)),
      }),
    ),
    Effect.catchTag("PlatformError", (error) =>
      notFound(error)
        ? Effect.succeed(Option.none<SessionStoreEntry[]>())
        : Effect.fail(
            unavailable("The Claude Code session history could not be read.")(),
          ),
    ),
  );

/**
 * An SDK session store over one account's folder, so the SDK reads that
 * account's transcripts and never the user's own. It writes nothing, and a
 * subagent transcript reads as absent.
 */
const accountTranscripts = (root: string): SessionStore => ({
  append: () =>
    Promise.reject(new Error("A Maia account transcript takes no writes.")),
  load: ({ sessionId, subpath }) =>
    Effect.runPromise(
      FileSystem.FileSystem.pipe(
        Effect.flatMap((fileSystem) =>
          subpath === undefined
            ? readAccountTranscript(fileSystem, root, sessionId)
            : Effect.succeed(Option.none<SessionStoreEntry[]>()),
        ),
        Effect.map(Option.getOrNull),
        Effect.provide(NodeFileSystem.layer),
      ),
    ),
});

/** Lifts the three SDK reads into Effect; nothing else in Maia calls them. */
export const sdkClaudeSessionStore: ClaudeSessionStore = {
  info: (sessionId) =>
    Effect.tryPromise({
      catch: unavailable("The Claude Code session could not be read."),
      try: () => getSessionInfo(sessionId),
    }),
  list: readWindow,
  messages: (sessionId, page, configRoot) =>
    Effect.tryPromise({
      catch: (error) =>
        error instanceof NodeRuntimeError
          ? error
          : unavailable("The Claude Code session history could not be read.")(),
      try: () =>
        getSessionMessages(
          sessionId,
          configRoot.kind === "maia-managed"
            ? { ...page, sessionStore: accountTranscripts(configRoot.path) }
            : page,
        ),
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
