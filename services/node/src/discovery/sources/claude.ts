import { join } from "node:path";

import {
  getSessionInfo,
  getSessionMessages,
  listSessions,
  type SDKSessionInfo,
  type SessionMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Effect, type FileSystem, Option, Schema } from "effect";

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

const readPidRecord = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.gen(function* () {
    const info = yield* fileSystem.stat(path);
    if (info.type !== "File" || Number(info.size) > MAXIMUM_PID_RECORD_BYTES)
      return Option.none<string>();
    const text = yield* fileSystem.readFileString(path);
    return Option.map(decodePidRecord(text), (record) => record.sessionId);
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

/**
 * Session IDs a running Claude Code process registered: the exact file
 * `<config root>/sessions/<pid>.json`, which Claude deletes on exit. Maia
 * reads no other file there. A record a crash left behind reads as live,
 * which refuses adoption rather than risking a second resume.
 */
export const readLiveClaudeSessions = (
  fileSystem: FileSystem.FileSystem,
  configRoot: string,
): Effect.Effect<ReadonlySet<string>> =>
  Effect.gen(function* () {
    const directory = join(configRoot, "sessions");
    const names = yield* fileSystem
      .readDirectory(directory)
      .pipe(Effect.orElseSucceed((): readonly string[] => []));
    const records = names
      .filter((name) => pidRecordName.test(name))
      .slice(0, MAXIMUM_PID_RECORDS);
    const ids = yield* Effect.forEach(
      records,
      (name) => readPidRecord(fileSystem, join(directory, name)),
      { concurrency: 8 },
    );
    return new Set(ids.flatMap((id) => (Option.isSome(id) ? [id.value] : [])));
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
