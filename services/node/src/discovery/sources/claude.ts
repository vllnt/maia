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

/**
 * Claude Code sessions through the Agent SDK, which reads the config root
 * named by `CLAUDE_CONFIG_DIR` or `~/.claude`. The SDK parses the head and
 * tail of each transcript in memory; Maia keeps metadata alone unless a caller
 * asks for content fields.
 */
export type ClaudeSessionStore = {
  readonly info: (
    sessionId: string,
  ) => Effect.Effect<SDKSessionInfo | undefined, NodeRuntimeError>;
  /** Interactive sessions; SDK-driven ones (Maia's, scripts) stay out. */
  readonly list: Effect.Effect<readonly SDKSessionInfo[], NodeRuntimeError>;
  readonly messages: (
    sessionId: string,
    page: { readonly limit: number; readonly offset: number },
  ) => Effect.Effect<readonly SessionMessage[], NodeRuntimeError>;
};

const unavailable = (message: string) => () =>
  makeNodeRuntimeError("repository_unavailable", message, true);

/** Lifts the three SDK reads into Effect; nothing else in Maia calls them. */
export const sdkClaudeSessionStore: ClaudeSessionStore = {
  info: (sessionId) =>
    Effect.tryPromise({
      catch: unavailable("The Claude Code session could not be read."),
      try: () => getSessionInfo(sessionId),
    }),
  list: Effect.tryPromise({
    catch: unavailable("Claude Code sessions could not be listed."),
    try: () => listSessions({ includeProgrammatic: false }),
  }),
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
};

type PidRecord = { readonly readable: boolean; readonly sessionId?: string };

const notFound = (error: PlatformError.PlatformError) =>
  error.reason._tag === "NotFound";

/** A record that vanished during the read belongs to a process that ended. */
const readPidRecord = (
  fileSystem: FileSystem.FileSystem,
  path: string,
): Effect.Effect<PidRecord> =>
  Effect.gen(function* () {
    const info = yield* fileSystem.stat(path);
    if (info.type !== "File" || Number(info.size) > MAXIMUM_PID_RECORD_BYTES)
      return { readable: false };
    const record = decodePidRecord(yield* fileSystem.readFileString(path));
    return Option.isNone(record)
      ? { readable: false }
      : { readable: true, sessionId: record.value.sessionId };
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
      (name) => readPidRecord(fileSystem, join(directory, name)),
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
