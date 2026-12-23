import {
  type Cause,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Queue,
  Scope,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import {
  type LineOutcome,
  pumpStdout,
  type ScreenSidecarOptions,
  type ScreenSidecarRequest,
  sendSidecarRequest,
  transport,
  unavailable,
} from "./sidecar/index.js";

type CandidateSpec = {
  readonly candidate: string;
  readonly trustedRoot: string;
};

const extension = () => (process.platform === "win32" ? ".exe" : "");
const siblingName = () =>
  `maia-screen-${process.platform}-${process.arch}${extension()}`;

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

export {
  MAX_SCREEN_REPLY_BYTES,
  MAX_SCREEN_REQUEST_BYTES,
  SCREEN_RPC_TIMEOUT_MS,
  type ScreenSidecarHandle,
  type ScreenSidecarOptions,
  type ScreenSidecarRequest,
  type ScreenSidecarSnapshot,
} from "./sidecar/index.js";
