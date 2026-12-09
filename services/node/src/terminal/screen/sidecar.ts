import {
  type Cause,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

export const SCREEN_RPC_TIMEOUT_MS = 5000;
export const MAX_SCREEN_REQUEST_BYTES = 512 * 1024;
export const MAX_SCREEN_REPLY_BYTES = 768 * 1024;

export type ScreenSidecarOptions = {
  /** Explicit trusted source-checkout root for development builds. */
  readonly developmentRoot?: string;
  /** Packaged Node entry path; checks sibling `maia-screen-<platform>-<arch>[.exe]`. */
  readonly nodeExecutablePath?: string;
  /** Injected test resolver; returned paths still pass lstat/permission verification. */
  readonly resolveBinary?: () => Effect.Effect<
    string | undefined,
    NodeRuntimeError
  >;
};

export type ScreenSidecarRequest =
  | {
      readonly cols: number;
      readonly id: string;
      readonly op: "open";
      readonly rows: number;
    }
  | {
      readonly cols: number;
      readonly id: string;
      readonly op: "resize";
      readonly rows: number;
    }
  | { readonly dataBase64: string; readonly id: string; readonly op: "feed" }
  | { readonly id: string; readonly op: "evict" }
  | { readonly id: string; readonly op: "snapshot" };

export type ScreenSidecarSnapshot = {
  readonly altScreen: boolean;
  readonly cols: number;
  readonly cursor: {
    readonly col: number;
    readonly row: number;
    readonly visible: boolean;
  };
  readonly rows: readonly string[];
  readonly rowsCount: number;
  readonly title: string;
};

export type ScreenSidecarHandle = {
  readonly close: Effect.Effect<void>;
  readonly send: (
    request: ScreenSidecarRequest,
  ) => Effect.Effect<ScreenSidecarSnapshot | undefined, NodeRuntimeError>;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const binaryExtension = (): string =>
  process.platform === "win32" ? ".exe" : "";

const siblingBinaryName = (): string =>
  `maia-screen-${process.platform}-${process.arch}${binaryExtension()}`;

const unavailable = (message: string) =>
  makeNodeRuntimeError("command_not_implemented", message);

const transport = (message: string, retryable = true) =>
  makeNodeRuntimeError("transport_failed", message, retryable);

const binaryStatError = (stat: FileSystem.File.Info): string | undefined => {
  if (stat.type !== "File") {
    return "The maia-screen binary must be a regular file, not a symlink.";
  }
  const owner = Option.getOrUndefined(stat.uid);
  if (
    process.getuid !== undefined &&
    owner !== undefined &&
    owner !== process.getuid()
  ) {
    return "The maia-screen binary must be owned by the current user.";
  }
  if ((stat.mode & 0o022) !== 0) {
    return "The maia-screen binary must not be group- or world-writable.";
  }
  if (process.platform !== "win32" && (stat.mode & 0o111) === 0) {
    return "The maia-screen binary is not executable.";
  }
  return undefined;
};

const checkBinaryStat = (
  candidate: string,
  stat: FileSystem.File.Info,
): Effect.Effect<string, NodeRuntimeError> => {
  const message = binaryStatError(stat);
  return message === undefined
    ? Effect.succeed(candidate)
    : Effect.fail(transport(message, false));
};

const verifyBinary = Effect.fn("TerminalScreen.verifyBinary")(function* (
  candidate: string,
): Effect.fn.Return<
  string | undefined,
  NodeRuntimeError,
  FileSystem.FileSystem
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const info = yield* fileSystem.lstat(candidate).pipe(
    Effect.map(Option.some),
    Effect.catchTag("PlatformError", (error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed(Option.none())
        : Effect.fail(
            transport("Could not inspect the maia-screen binary.", false),
          ),
    ),
  );
  return Option.isNone(info)
    ? undefined
    : yield* checkBinaryStat(candidate, info.value);
});

/** Explicit development checkout root for non-release Node builds. */
export const developmentRootFromNodeExecutable = (
  nodeExecutablePath?: string,
  commit?: string,
): string | undefined => {
  if (commit !== undefined || nodeExecutablePath === undefined)
    return undefined;
  const normalized = nodeExecutablePath.replaceAll("\\", "/");
  const match =
    /^(.*)\/services\/node\/(?:dist|src)\/bin\/maia-node\.[cm]?[jt]s$/u.exec(
      normalized,
    );
  return match?.[1];
};

const developmentCandidates = (path: Path.Path, root?: string) => {
  if (root === undefined) return [];
  const extension = binaryExtension();
  return [
    path.join(root, "target", "release", `maia-screen${extension}`),
    path.join(root, "target", "debug", `maia-screen${extension}`),
  ];
};

const candidatePaths = (
  path: Path.Path,
  options: ScreenSidecarOptions,
): readonly string[] => [
  ...(options.nodeExecutablePath === undefined
    ? []
    : [
        path.join(
          path.dirname(options.nodeExecutablePath),
          siblingBinaryName(),
        ),
      ]),
  ...developmentCandidates(path, options.developmentRoot),
];

const firstVerifiedBinary = (
  candidates: readonly string[],
  index = 0,
): Effect.Effect<
  string | undefined,
  NodeRuntimeError,
  FileSystem.FileSystem
> =>
  index >= candidates.length
    ? Effect.sync((): string | undefined => undefined)
    : verifyBinary(candidates[index] ?? "").pipe(
        Effect.flatMap((found) =>
          found === undefined
            ? firstVerifiedBinary(candidates, index + 1)
            : Effect.succeed(found),
        ),
      );

export const resolveScreenBinary = Effect.fn("TerminalScreen.resolveBinary")(
  function* (
    options: ScreenSidecarOptions,
  ): Effect.fn.Return<
    string,
    NodeRuntimeError,
    FileSystem.FileSystem | Path.Path
  > {
    const path = yield* Path.Path;
    if (options.resolveBinary !== undefined) {
      const injected = yield* options.resolveBinary();
      const verified =
        injected === undefined ? undefined : yield* verifyBinary(injected);
      return verified === undefined
        ? yield* Effect.fail(
            unavailable(
              "Terminal screen rendering is unavailable: maia-screen binary is missing.",
            ),
          )
        : verified;
    }
    const found = yield* firstVerifiedBinary(candidatePaths(path, options));
    return found === undefined
      ? yield* Effect.fail(
          unavailable(
            "Terminal screen rendering is unavailable: maia-screen binary is not installed.",
          ),
        )
      : found;
  },
);

const concatChunks = (
  parts: readonly Uint8Array[],
  total: number,
): Uint8Array => {
  const output = new Uint8Array(total);
  parts.reduce((offset, part) => {
    output.set(part, offset);
    return offset + part.byteLength;
  }, 0);
  return output;
};

type LineOutcome =
  | { readonly kind: "eof" }
  | { readonly kind: "line"; readonly text: string }
  | { readonly kind: "overflow" };

type LineBuffer = {
  failed: boolean;
  readonly parts: Uint8Array[];
  totalBytes: number;
};

const emitLine = (
  buffer: LineBuffer,
  segment: Uint8Array,
  replies: Queue.Queue<LineOutcome>,
): Effect.Effect<void> => {
  if (buffer.totalBytes + segment.byteLength > MAX_SCREEN_REPLY_BYTES) {
    buffer.failed = true;
    return Queue.offer(replies, { kind: "overflow" }).pipe(Effect.asVoid);
  }
  buffer.parts.push(segment);
  const bytes = concatChunks(
    buffer.parts,
    buffer.totalBytes + segment.byteLength,
  );
  buffer.parts.length = 0;
  buffer.totalBytes = 0;
  const text = decoder.decode(bytes);
  return text.length === 0
    ? Effect.void
    : Queue.offer(replies, { kind: "line", text }).pipe(Effect.asVoid);
};

const appendTail = (
  buffer: LineBuffer,
  tail: Uint8Array,
  replies: Queue.Queue<LineOutcome>,
): Effect.Effect<void> => {
  if (buffer.totalBytes + tail.byteLength > MAX_SCREEN_REPLY_BYTES) {
    buffer.failed = true;
    return Queue.offer(replies, { kind: "overflow" }).pipe(Effect.asVoid);
  }
  buffer.parts.push(tail);
  buffer.totalBytes += tail.byteLength;
  return Effect.void;
};

const consumeChunk = (
  buffer: LineBuffer,
  replies: Queue.Queue<LineOutcome>,
  slice: { readonly chunk: Uint8Array; readonly start: number },
): Effect.Effect<void> => {
  if (buffer.failed || slice.start >= slice.chunk.byteLength)
    return Effect.void;
  const newline = slice.chunk.indexOf(10, slice.start);
  if (newline === -1) {
    return appendTail(buffer, slice.chunk.subarray(slice.start), replies);
  }
  return emitLine(
    buffer,
    slice.chunk.subarray(slice.start, newline),
    replies,
  ).pipe(
    Effect.andThen(
      Effect.suspend(() =>
        consumeChunk(buffer, replies, {
          chunk: slice.chunk,
          start: newline + 1,
        }),
      ),
    ),
  );
};

/** Reads newline-delimited frames bounded to `MAX_SCREEN_REPLY_BYTES` before buffering. */
const pumpBoundedLines = (
  stdout: Stream.Stream<Uint8Array, unknown>,
  replies: Queue.Queue<LineOutcome>,
) =>
  Effect.suspend(() => {
    const buffer: LineBuffer = { failed: false, parts: [], totalBytes: 0 };
    return stdout.pipe(
      Stream.runForEach((chunk) =>
        consumeChunk(buffer, replies, { chunk, start: 0 }),
      ),
      Effect.catch(() => Effect.void),
      Effect.ensuring(Queue.offer(replies, { kind: "eof" })),
    );
  });

const sidecarSnapshotReplySchema = Schema.Struct({
  altScreen: Schema.Boolean,
  cols: Schema.Number,
  cursor: Schema.Struct({
    col: Schema.Number,
    row: Schema.Number,
    visible: Schema.Boolean,
  }),
  ok: Schema.Literal(true),
  rows: Schema.Array(Schema.String),
  rowsCount: Schema.Number,
  title: Schema.String,
});

const sidecarErrorReplySchema = Schema.Struct({
  code: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  ok: Schema.Literal(false),
});

const sidecarReplySchema = Schema.Union([
  sidecarSnapshotReplySchema,
  Schema.Struct({ ok: Schema.Literal(true) }),
  sidecarErrorReplySchema,
]);

const decodeSidecarReply = Schema.decodeUnknownEffect(
  Schema.fromJsonString(sidecarReplySchema),
);

const rejectSidecarError = (reply: {
  readonly code?: string;
  readonly error?: string;
}): Effect.Effect<never, NodeRuntimeError> => {
  const code = reply.code ?? "unknown";
  const message =
    reply.error ?? "The maia-screen sidecar rejected the request.";
  return code === "invalid_size" || code === "response_too_large"
    ? Effect.fail(makeNodeRuntimeError("frame_invalid", message, false))
    : Effect.fail(transport(message, code !== "invalid_request"));
};

const parseReply = (
  raw: string,
  expectSnapshot: boolean,
): Effect.Effect<ScreenSidecarSnapshot | undefined, NodeRuntimeError> =>
  decodeSidecarReply(raw).pipe(
    Effect.mapError(() =>
      transport("The maia-screen sidecar returned malformed JSON."),
    ),
    Effect.flatMap((reply) => {
      if (!reply.ok) return rejectSidecarError(reply);
      if (!expectSnapshot) {
        return Effect.sync((): ScreenSidecarSnapshot | undefined => undefined);
      }
      if (!("rows" in reply)) {
        return Effect.fail(
          transport("The maia-screen snapshot reply was malformed."),
        );
      }
      return Effect.succeed({
        altScreen: reply.altScreen,
        cols: reply.cols,
        cursor: reply.cursor,
        rows: reply.rows,
        rowsCount: reply.rowsCount,
        title: reply.title,
      });
    }),
  );

const decodeLineOutcome = (
  outcome: LineOutcome,
): Effect.Effect<string, NodeRuntimeError> => {
  if (outcome.kind === "overflow") {
    return Effect.fail(
      makeNodeRuntimeError(
        "frame_invalid",
        "Screen reply exceeded 768 KiB.",
        false,
      ),
    );
  }
  if (outcome.kind === "eof") {
    return Effect.fail(
      transport("The maia-screen sidecar exited unexpectedly."),
    );
  }
  return Effect.succeed(outcome.text);
};

const takeBoundedReply = (
  replies: Queue.Queue<LineOutcome>,
): Effect.Effect<string, NodeRuntimeError> =>
  Queue.take(replies).pipe(
    Effect.timeoutOrElse({
      duration: SCREEN_RPC_TIMEOUT_MS,
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "The maia-screen sidecar did not respond within 5 seconds.",
            true,
          ),
        ),
    }),
    Effect.flatMap(decodeLineOutcome),
  );

const sendSidecarRequest = (
  stdin: Queue.Queue<Uint8Array, Cause.Done>,
  replies: Queue.Queue<LineOutcome>,
  request: ScreenSidecarRequest,
): Effect.Effect<ScreenSidecarSnapshot | undefined, NodeRuntimeError> => {
  const payload = encoder.encode(`${JSON.stringify(request)}\n`);
  if (payload.byteLength > MAX_SCREEN_REQUEST_BYTES + 1) {
    return Effect.fail(
      makeNodeRuntimeError(
        "frame_invalid",
        "Screen request exceeds 512 KiB.",
        false,
      ),
    );
  }
  return Queue.offer(stdin, payload).pipe(
    Effect.mapError(() => transport("The maia-screen stdin stream is closed.")),
    Effect.andThen(takeBoundedReply(replies)),
    Effect.flatMap((text) => parseReply(text, request.op === "snapshot")),
  );
};

const spawnChildInScope = (
  spawner: ChildProcessSpawner["Service"],
  binary: string,
  input: {
    readonly childScope: Scope.Closeable;
    readonly stdin: Queue.Queue<Uint8Array, Cause.Done>;
  },
) =>
  spawner
    .spawn(
      ChildProcess.make(binary, [], {
        extendEnv: false,
        forceKillAfter: "1 second",
        stderr: "ignore",
        stdin: Stream.fromQueue(input.stdin),
        stdout: "pipe",
      }),
    )
    .pipe(
      Scope.provide(input.childScope),
      Effect.mapError(() =>
        transport("Could not spawn the maia-screen sidecar process."),
      ),
      Effect.onError(() => Scope.close(input.childScope, Exit.void)),
    );

export const spawnScreenSidecar = Effect.fn("TerminalScreen.spawnSidecar")(
  function* (
    options: ScreenSidecarOptions,
  ): Effect.fn.Return<
    ScreenSidecarHandle,
    NodeRuntimeError,
    ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  > {
    const binary = yield* resolveScreenBinary(options);
    const spawner = yield* ChildProcessSpawner;
    const childScope = yield* Scope.make("sequential");
    const stdin = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    const replies = yield* Queue.unbounded<LineOutcome>();
    const handle = yield* spawnChildInScope(spawner, binary, {
      childScope,
      stdin,
    });
    yield* pumpBoundedLines(handle.stdout, replies).pipe(
      Effect.forkIn(childScope),
    );
    const close = Queue.end(stdin).pipe(
      Effect.ignore,
      Effect.andThen(Scope.close(childScope, Exit.void)),
    );
    return {
      close,
      send: (request) => sendSidecarRequest(stdin, replies, request),
    };
  },
);
