import {
  type Cause,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Queue,
  Scope,
} from "effect";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import {
  type CandidateSpec,
  candidateSpecs,
  type LineOutcome,
  posixUidError,
  pumpStdout,
  requireBinary,
  resolveRealPath,
  type ScreenSidecarOptions,
  type ScreenSidecarRequest,
  sendSidecarRequest,
  spawnInScope,
  transport,
} from "./sidecar/index.js";
export {
  MAX_SCREEN_REPLY_BYTES,
  MAX_SCREEN_REQUEST_BYTES,
  SCREEN_RPC_TIMEOUT_MS,
  type ScreenSidecarHandle,
  type ScreenSidecarOptions,
  type ScreenSidecarRequest,
  type ScreenSidecarSnapshot,
} from "./sidecar/index.js";
export { developmentRootFromNodeExecutable } from "./sidecar/index.js";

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
