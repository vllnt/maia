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
  /** Injected test resolver; returned paths still pass lstat/ancestor/mode checks. */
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

type CandidateSpec = {
  readonly candidate: string;
  readonly trustedRoot: string;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const extension = () => (process.platform === "win32" ? ".exe" : "");
const siblingName = () =>
  `maia-screen-${process.platform}-${process.arch}${extension()}`;
const unavailable = (message: string) =>
  makeNodeRuntimeError("command_not_implemented", message);
const transport = (message: string, retryable = true) =>
  makeNodeRuntimeError("transport_failed", message, retryable);

const posixUidError = (
  stat: FileSystem.File.Info,
  allowRoot: boolean,
): string | undefined => {
  if (process.platform === "win32") return undefined;
  const uid = process.getuid?.();
  const owner = Option.getOrUndefined(stat.uid);
  if (uid === undefined || owner === undefined) {
    return "Cannot verify owner of maia-screen path.";
  }
  if (owner !== uid && (!allowRoot || owner !== 0)) {
    return "The maia-screen path must be owned by the current user.";
  }
  return undefined;
};

const binaryStatError = (stat: FileSystem.File.Info): string | undefined => {
  if (stat.type !== "File") {
    return "The maia-screen binary must be a regular file, not a symlink.";
  }
  const ownerError = posixUidError(stat, false);
  if (ownerError !== undefined) return ownerError;
  if ((stat.mode & 0o022) !== 0) {
    return "The maia-screen binary must not be group- or world-writable.";
  }
  if (process.platform !== "win32" && (stat.mode & 0o111) === 0) {
    return "The maia-screen binary is not executable.";
  }
  return undefined;
};

const directoryStatError = (stat: FileSystem.File.Info): string | undefined => {
  if (stat.type !== "Directory") {
    return "The maia-screen parent directory must not be a symlink.";
  }
  const ownerError = posixUidError(stat, true);
  if (ownerError !== undefined) return ownerError;
  const stickyRoot =
    Option.getOrUndefined(stat.uid) === 0 && (stat.mode & 0o1000) !== 0;
  if ((stat.mode & 0o022) !== 0 && !stickyRoot) {
    return "The maia-screen parent directory must not be group- or world-writable.";
  }
  return undefined;
};

const verifyAncestors = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  walk: { readonly directory: string; readonly stopAt?: string },
): Effect.Effect<void, NodeRuntimeError> =>
  fileSystem.lstat(walk.directory).pipe(
    Effect.mapError(() =>
      transport("Could not inspect the maia-screen parent directory.", false),
    ),
    Effect.flatMap((stat) => {
      const error = directoryStatError(stat);
      if (error !== undefined) return Effect.fail(transport(error, false));
      const parent = path.dirname(walk.directory);
      return walk.directory === walk.stopAt || parent === walk.directory
        ? Effect.void
        : verifyAncestors(fileSystem, path, {
            directory: parent,
            ...(walk.stopAt === undefined ? {} : { stopAt: walk.stopAt }),
          });
    }),
  );

const resolveRealPath = (
  fileSystem: FileSystem.FileSystem,
  target: string,
): Effect.Effect<string, NodeRuntimeError> =>
  fileSystem
    .realPath(target)
    .pipe(
      Effect.mapError(() =>
        transport("Could not resolve the maia-screen canonical path.", false),
      ),
    );

const verifyCanonicalLeaf = (
  fileSystem: FileSystem.FileSystem,
  canonical: string,
): Effect.Effect<string, NodeRuntimeError> =>
  fileSystem.lstat(canonical).pipe(
    Effect.mapError(() =>
      transport("Could not inspect the maia-screen binary.", false),
    ),
    Effect.flatMap((stat) => {
      const error = binaryStatError(stat);
      return error === undefined
        ? Effect.succeed(canonical)
        : Effect.fail(transport(error, false));
    }),
  );

const verifyCanonicalPath = Effect.fn("TerminalScreen.verifyCanonicalPath")(
  function* (spec: CandidateSpec) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* verifyAncestors(fileSystem, path, {
      directory: path.dirname(spec.candidate),
      stopAt: spec.trustedRoot,
    });
    const canonical = yield* resolveRealPath(fileSystem, spec.candidate);
    const trustedCanonical = yield* resolveRealPath(
      fileSystem,
      spec.trustedRoot,
    );
    if (
      path.relative(trustedCanonical, canonical) !==
      path.relative(spec.trustedRoot, spec.candidate)
    ) {
      return yield* Effect.fail(
        transport("The maia-screen path must not traverse a symlink.", false),
      );
    }
    yield* verifyAncestors(fileSystem, path, {
      directory: path.dirname(canonical),
    });
    return yield* verifyCanonicalLeaf(fileSystem, canonical);
  },
);

const verifyCandidate = Effect.fn("TerminalScreen.verifyCandidate")(function* (
  spec: CandidateSpec,
): Effect.fn.Return<
  string | undefined,
  NodeRuntimeError,
  FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const info = yield* fileSystem.lstat(spec.candidate).pipe(
    Effect.map(Option.some),
    Effect.catchTag("PlatformError", (error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed(Option.none())
        : Effect.fail(
            transport("Could not inspect the maia-screen binary.", false),
          ),
    ),
  );
  if (Option.isNone(info)) return undefined;
  const leafError = binaryStatError(info.value);
  if (leafError !== undefined)
    return yield* Effect.fail(transport(leafError, false));
  return yield* verifyCanonicalPath(spec);
});

/** Explicit development checkout root for non-release Node builds. */
export const developmentRootFromNodeExecutable = (
  nodeExecutablePath?: string,
  commit?: string,
): string | undefined => {
  if (commit !== undefined || nodeExecutablePath === undefined)
    return undefined;
  const normalized = nodeExecutablePath.replaceAll("\\", "/");
  return /^(.*)\/services\/node\/(?:dist|src)\/bin\/maia-node\.[cm]?[jt]s$/u.exec(
    normalized,
  )?.[1];
};

const siblingSpec = (
  path: Path.Path,
  nodeExecutablePath: string | undefined,
): readonly CandidateSpec[] => {
  if (nodeExecutablePath === undefined) return [];
  const directory = path.dirname(nodeExecutablePath);
  return [
    {
      candidate: path.join(directory, siblingName()),
      trustedRoot: directory,
    },
  ];
};

const candidateSpecs = (
  path: Path.Path,
  options: ScreenSidecarOptions,
): readonly CandidateSpec[] => {
  const root = options.developmentRoot;
  const development =
    root === undefined
      ? []
      : ["release", "debug"].map((profile) => ({
          candidate: path.join(
            root,
            "target",
            profile,
            `maia-screen${extension()}`,
          ),
          trustedRoot: root,
        }));
  return [...siblingSpec(path, options.nodeExecutablePath), ...development];
};

const firstVerified = (
  specs: readonly CandidateSpec[],
  index = 0,
): Effect.Effect<
  string | undefined,
  NodeRuntimeError,
  FileSystem.FileSystem | Path.Path
> => {
  const spec = specs[index];
  if (spec === undefined)
    return Effect.sync((): string | undefined => undefined);
  return verifyCandidate(spec).pipe(
    Effect.flatMap((found) =>
      found === undefined
        ? firstVerified(specs, index + 1)
        : Effect.succeed(found),
    ),
  );
};

const requireBinary = (found: string | undefined, message: string) =>
  found === undefined
    ? Effect.fail(unavailable(message))
    : Effect.succeed(found);

export const resolveScreenBinary = Effect.fn("TerminalScreen.resolveBinary")(
  function* (options: ScreenSidecarOptions) {
    const path = yield* Path.Path;
    if (options.resolveBinary !== undefined) {
      const injected = yield* options.resolveBinary();
      const verified =
        injected === undefined
          ? undefined
          : yield* verifyCandidate({
              candidate: injected,
              trustedRoot: path.dirname(injected),
            });
      return yield* requireBinary(
        verified,
        "Terminal screen rendering is unavailable: maia-screen binary is missing.",
      );
    }
    const found = yield* firstVerified(candidateSpecs(path, options));
    return yield* requireBinary(
      found,
      "Terminal screen rendering is unavailable: maia-screen binary is not installed.",
    );
  },
);

type LineOutcome =
  | { readonly kind: "eof" }
  | { readonly kind: "line"; readonly text: string }
  | { readonly kind: "overflow" };

type LineBuffer = {
  failed: boolean;
  readonly parts: Uint8Array[];
  total: number;
};

const pushPart = (
  buffer: LineBuffer,
  part: Uint8Array,
  replies: Queue.Queue<LineOutcome>,
): Effect.Effect<boolean> => {
  if (buffer.total + part.byteLength > MAX_SCREEN_REPLY_BYTES) {
    buffer.failed = true;
    return Queue.offer(replies, { kind: "overflow" }).pipe(Effect.as(false));
  }
  buffer.parts.push(part);
  buffer.total += part.byteLength;
  return Effect.succeed(true);
};

const flushLine = (
  buffer: LineBuffer,
  replies: Queue.Queue<LineOutcome>,
): Effect.Effect<void> => {
  const bytes = new Uint8Array(buffer.total);
  buffer.parts.reduce((offset, part) => {
    bytes.set(part, offset);
    return offset + part.byteLength;
  }, 0);
  buffer.parts.length = 0;
  buffer.total = 0;
  const text = decoder.decode(bytes);
  return text.length === 0
    ? Effect.void
    : Queue.offer(replies, { kind: "line", text }).pipe(Effect.asVoid);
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
    return pushPart(buffer, slice.chunk.subarray(slice.start), replies).pipe(
      Effect.asVoid,
    );
  }
  const part = slice.chunk.subarray(slice.start, newline);
  const next = { chunk: slice.chunk, start: newline + 1 };
  return pushPart(buffer, part, replies).pipe(
    Effect.flatMap((ok) =>
      ok
        ? flushLine(buffer, replies).pipe(
            Effect.andThen(
              Effect.suspend(() => consumeChunk(buffer, replies, next)),
            ),
          )
        : Effect.void,
    ),
  );
};

const sidecarReplySchema = Schema.Union([
  Schema.Struct({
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
  }),
  Schema.Struct({ ok: Schema.Literal(true) }),
  Schema.Struct({
    code: Schema.optional(Schema.String),
    error: Schema.optional(Schema.String),
    ok: Schema.Literal(false),
  }),
]);

const decodeSidecarReply = Schema.decodeUnknownEffect(
  Schema.fromJsonString(sidecarReplySchema),
);

const mapReply = (
  reply: typeof sidecarReplySchema.Type,
  expectSnapshot: boolean,
): Effect.Effect<ScreenSidecarSnapshot | undefined, NodeRuntimeError> => {
  if (!reply.ok) {
    const code = reply.code ?? "unknown";
    const message =
      reply.error ?? "The maia-screen sidecar rejected the request.";
    return code === "invalid_size" || code === "response_too_large"
      ? Effect.fail(makeNodeRuntimeError("frame_invalid", message, false))
      : Effect.fail(transport(message, code !== "invalid_request"));
  }
  if (!expectSnapshot) {
    return Effect.sync((): ScreenSidecarSnapshot | undefined => undefined);
  }
  return "rows" in reply
    ? Effect.succeed({
        altScreen: reply.altScreen,
        cols: reply.cols,
        cursor: reply.cursor,
        rows: reply.rows,
        rowsCount: reply.rowsCount,
        title: reply.title,
      })
    : Effect.fail(transport("The maia-screen snapshot reply was malformed."));
};

const parseReply = (
  raw: string,
  expectSnapshot: boolean,
): Effect.Effect<ScreenSidecarSnapshot | undefined, NodeRuntimeError> =>
  decodeSidecarReply(raw).pipe(
    Effect.mapError(() =>
      transport("The maia-screen sidecar returned malformed JSON."),
    ),
    Effect.flatMap((reply) => mapReply(reply, expectSnapshot)),
  );

const takeReply = (replies: Queue.Queue<LineOutcome>) =>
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
    Effect.flatMap((outcome) => {
      if (outcome.kind === "overflow") {
        return Effect.fail(
          makeNodeRuntimeError(
            "frame_invalid",
            "Screen reply exceeded 768 KiB.",
            false,
          ),
        );
      }
      return outcome.kind === "eof"
        ? Effect.fail(transport("The maia-screen sidecar exited unexpectedly."))
        : Effect.succeed(outcome.text);
    }),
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
    Effect.andThen(takeReply(replies)),
    Effect.flatMap((text) => parseReply(text, request.op === "snapshot")),
  );
};

const pumpStdout = (
  stdout: Stream.Stream<Uint8Array, unknown>,
  replies: Queue.Queue<LineOutcome>,
) =>
  Effect.suspend(() => {
    const buffer: LineBuffer = { failed: false, parts: [], total: 0 };
    return stdout.pipe(
      Stream.runForEach((chunk) =>
        consumeChunk(buffer, replies, { chunk, start: 0 }),
      ),
      Effect.catch(() => Effect.void),
      Effect.ensuring(Queue.offer(replies, { kind: "eof" })),
    );
  });

const spawnInScope = (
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
      Effect.onExit((exit) =>
        Exit.isFailure(exit)
          ? Scope.close(input.childScope, Exit.void)
          : Effect.void,
      ),
    );

export const spawnScreenSidecar = Effect.fn("TerminalScreen.spawnSidecar")(
  function* (options: ScreenSidecarOptions, ownerScope?: Scope.Closeable) {
    const spawner = yield* ChildProcessSpawner;
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const binary = yield* restore(resolveScreenBinary(options));
        const childScope = ownerScope ?? (yield* Scope.make("sequential"));
        const stdin = yield* Queue.unbounded<Uint8Array, Cause.Done>();
        const replies = yield* Queue.unbounded<LineOutcome>();
        const handle = yield* restore(
          spawnInScope(spawner, binary, { childScope, stdin }),
        );
        yield* pumpStdout(handle.stdout, replies).pipe(
          Effect.forkIn(childScope),
        );
        return {
          close: Queue.end(stdin).pipe(
            Effect.ignore,
            Effect.andThen(Scope.close(childScope, Exit.void)),
          ),
          send: (request: ScreenSidecarRequest) =>
            sendSidecarRequest(stdin, replies, request),
        };
      }),
    );
  },
);
