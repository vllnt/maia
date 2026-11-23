import { join } from "node:path";

import { Effect, FileSystem, Option, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
const DIRECTORY = "kept-terminals";
const EXTENSION = ".json";
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const GROUP_AND_WORLD_BITS = 0o077;
const SAFE_TERMINAL_ID = /^[\w-]{1,128}$/u;

const processLimits = {
  maximumCpuTimeMilliseconds: Schema.Number,
  maximumMemoryBytes: Schema.Number,
  maximumProcessCount: Schema.Number,
  maximumWallTimeMilliseconds: Schema.Number,
};

const launchRequestSchema = Schema.Struct({
  arguments_: Schema.Array(Schema.String),
  environment: Schema.Record(Schema.String, Schema.UndefinedOr(Schema.String)),
  executable: Schema.String,
  interactiveTerminal: Schema.Struct({
    columns: Schema.Number,
    generation: Schema.Number,
    nativeOperationSequence: Schema.Number,
    rows: Schema.Number,
    terminalId: Schema.String,
  }),
  limits: Schema.Struct(processLimits),
  owner: Schema.Struct({
    commandId: Schema.String,
    kind: Schema.Literal("interactive-terminal"),
    terminalId: Schema.String,
    workspaceId: Schema.String,
  }),
  repositoryAuthority: Schema.Struct({
    gitCommonDevice: Schema.String,
    gitCommonDirectory: Schema.String,
    gitCommonInode: Schema.String,
    rootDevice: Schema.String,
    rootInode: Schema.String,
    rootPath: Schema.String,
  }),
  standardInput: Schema.Literal("pipe"),
  streamLimits: Schema.Struct({
    maximumDataChunkBytes: Schema.Number,
    maximumPendingInputBytes: Schema.Number,
    maximumPendingOutputBytes: Schema.Number,
  }),
  workingDirectory: Schema.String,
});

const recordSchema = Schema.Struct({
  adoption: Schema.Struct({
    capabilityBitmap: Schema.BigIntFromString,
    nonce: Schema.Uint8ArrayFromHex,
    selectedTier: Schema.Literals([
      "cooperative_multi_pgid",
      "cooperative_pi_rpc_conversation",
      "hard_containment",
      "local_user_interactive_terminal",
      "vouched_runtime",
    ]),
    targetTriple: Schema.String,
    token: Schema.Uint8ArrayFromHex,
  }),
  request: launchRequestSchema,
});

const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(recordSchema));
const decodeRecord = Schema.decodeUnknownEffect(
  Schema.fromJsonString(recordSchema),
);

/**
 * What a Node that starts later needs to take back the Terminal of a helper
 * that kept its tree: the lease secret, the launch nonce and the answers of the
 * launch, and the launch request. The request holds the first Terminal
 * operation; the Terminal's last operation is the one its database keeps.
 */
export type KeptTerminalRecord = typeof recordSchema.Type;

/**
 * One owner-private file for each Terminal a helper may keep. The lease secret
 * is in it, so the files are never in a receipt, an event, a log or `.maia`.
 */
export type KeptTerminalRecords = {
  /** The Terminals that have a record; none when the folder is absent or unreadable. */
  readonly ids: Effect.Effect<readonly string[]>;
  /** The record of a Terminal; none when absent, shared, malformed or another Terminal's. */
  readonly read: (
    terminalId: string,
  ) => Effect.Effect<Option.Option<KeptTerminalRecord>>;
  /** Drops the record when the Terminal ends or is not adopted; no record is no error. */
  readonly remove: (terminalId: string) => Effect.Effect<void>;
  /** Stores a new record, never over an existing one. */
  readonly write: (
    terminalId: string,
    record: KeptTerminalRecord,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

/** Where a profile keeps the records: inside its owner-private state folder. */
export const keptTerminalDirectory = (stateDirectory: string): string =>
  join(stateDirectory, DIRECTORY);

const unwritable = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "storage_failed",
    "The Terminal record could not be stored.",
  );

type Store = {
  readonly directory: string;
  readonly fileSystem: FileSystem.FileSystem;
};

const recordPath = (store: Store, terminalId: string): string =>
  join(store.directory, `${terminalId}${EXTENSION}`);

const listIds = (store: Store): Effect.Effect<readonly string[]> =>
  store.fileSystem.readDirectory(store.directory).pipe(
    Effect.map((names) =>
      names
        .filter((name) => name.endsWith(EXTENSION))
        .map((name) => name.slice(0, -EXTENSION.length))
        .filter((id) => SAFE_TERMINAL_ID.test(id)),
    ),
    Effect.orElseSucceed((): readonly string[] => []),
  );

const readPrivate = Effect.fnUntraced(function* (
  store: Store,
  terminalId: string,
) {
  const path = recordPath(store, terminalId);
  const info = yield* store.fileSystem.stat(path);
  if (info.type !== "File" || (info.mode & GROUP_AND_WORLD_BITS) !== 0) {
    return Option.none<KeptTerminalRecord>();
  }
  const record = yield* decodeRecord(
    yield* store.fileSystem.readFileString(path),
  );
  return record.request.interactiveTerminal.terminalId === terminalId
    ? Option.some(record)
    : Option.none<KeptTerminalRecord>();
});

const readRecord = (
  store: Store,
  terminalId: string,
): Effect.Effect<Option.Option<KeptTerminalRecord>> =>
  SAFE_TERMINAL_ID.test(terminalId)
    ? readPrivate(store, terminalId).pipe(
        Effect.orElseSucceed(() => Option.none<KeptTerminalRecord>()),
      )
    : Effect.succeed(Option.none());

const removeRecord = (store: Store, terminalId: string): Effect.Effect<void> =>
  SAFE_TERMINAL_ID.test(terminalId)
    ? store.fileSystem
        .remove(recordPath(store, terminalId), { force: true })
        .pipe(
          Effect.catch(() =>
            Effect.logWarning("maia.node.terminal_record_not_removed"),
          ),
        )
    : Effect.void;

const writeRecord = (
  store: Store,
  terminalId: string,
  record: KeptTerminalRecord,
): Effect.Effect<void, NodeRuntimeError> =>
  SAFE_TERMINAL_ID.test(terminalId)
    ? encodeRecord(record).pipe(
        Effect.tap(() =>
          store.fileSystem.makeDirectory(store.directory, {
            mode: PRIVATE_DIRECTORY_MODE,
            recursive: true,
          }),
        ),
        Effect.flatMap((body) =>
          store.fileSystem.writeFileString(
            recordPath(store, terminalId),
            body,
            { flag: "wx", mode: PRIVATE_FILE_MODE },
          ),
        ),
        Effect.mapError(unwritable),
      )
    : Effect.fail(unwritable());

export const makeKeptTerminalRecords = Effect.fn("KeptTerminals.makeRecords")(
  function* (
    directory: string,
  ): Effect.fn.Return<KeptTerminalRecords, never, FileSystem.FileSystem> {
    const store = { directory, fileSystem: yield* FileSystem.FileSystem };
    return {
      ids: listIds(store),
      read: (terminalId) => readRecord(store, terminalId),
      remove: (terminalId) => removeRecord(store, terminalId),
      write: (terminalId, record) => writeRecord(store, terminalId, record),
    };
  },
);
