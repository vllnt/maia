import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

import type {
  ExecutionFileReadParameters,
  ExecutionFileReadResult,
} from "@maiaos/protocol/execution-candidate";
import { MAX_EXECUTION_FILE_READ_BYTES } from "@maiaos/protocol/execution-candidate";
import { Context, Effect, Exit, Layer } from "effect";

import type { RepositoryInspector } from "../project-workspace/repository/inspector.js";
import type { NodeRuntimeError } from "../runtime/errors.js";
import type { NodeDatabaseResource } from "../storage/node-database.js";

import type {
  ExecutionFileReadFailure,
  ExecutionFileReadSettlement,
} from "./file-operation-storage.js";
import type { ExecutionInstanceLaunchIdentity } from "./instance-storage.js";
import { executionFileReadRequestDigest } from "./request-digest.js";

const FILE_READ_DEADLINE_MS = 3000;

class FileReadPolicyError extends Error {
  readonly failure: ExecutionFileReadFailure;

  constructor(failure: ExecutionFileReadFailure, message: string) {
    super(message);
    this.name = "FileReadPolicyError";
    this.failure = failure;
  }
}

const policyError = (
  failure: ExecutionFileReadFailure,
  message: string,
): FileReadPolicyError => new FileReadPolicyError(failure, message);

const mapFileError = (error: unknown): FileReadPolicyError => {
  if (error instanceof FileReadPolicyError) return error;
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : undefined;
  if (code === "ENOENT" || code === "ENOTDIR") {
    return policyError("file_not_found", "The registered file does not exist.");
  }
  if (code === "ELOOP") {
    return policyError("path_invalid", "The registered file path is invalid.");
  }
  return policyError("file_changed", "The registered file could not be read.");
};

const resolveTarget = (
  rootPath: string,
  relativePath: string,
): { readonly segments: readonly string[]; readonly target: string } => {
  const target = resolve(rootPath, relativePath);
  const fromRoot = relative(rootPath, target);
  if (
    fromRoot.length === 0 ||
    fromRoot.startsWith("..") ||
    isAbsolute(fromRoot)
  ) {
    throw policyError("path_invalid", "The file path escapes its instance.");
  }
  return { segments: relativePath.split("/"), target };
};

const verifyComponent = (
  rootPath: string,
  segments: readonly string[],
  index: number,
): Promise<BigIntStats> => {
  const path = join(rootPath, ...segments.slice(0, index + 1));
  return lstat(path, { bigint: true }).then((metadata) => {
    if (metadata.isSymbolicLink()) {
      throw policyError("path_invalid", "Symbolic-link file paths are denied.");
    }
    const isFinal = index === segments.length - 1;
    if (!isFinal && !metadata.isDirectory()) {
      throw policyError(
        "file_not_found",
        "A file path parent is not a folder.",
      );
    }
    if (isFinal) {
      if (!metadata.isFile()) {
        throw policyError(
          "file_not_regular",
          "The target is not a regular file.",
        );
      }
      return metadata;
    }
    return verifyComponent(rootPath, segments, index + 1);
  });
};

const sameFile = (left: BigIntStats, right: BigIntStats): boolean =>
  left.dev === right.dev &&
  left.ino === right.ino &&
  left.size === right.size &&
  left.mtimeNs === right.mtimeNs &&
  left.ctimeNs === right.ctimeNs;

type ReadChunkInput = {
  readonly bytes: Buffer;
  readonly handle: Awaited<ReturnType<typeof open>>;
  readonly offset: number;
  readonly signal: AbortSignal;
};

const readChunk = async (input: ReadChunkInput): Promise<number> => {
  if (input.signal.aborted) throw input.signal.reason;
  if (input.offset === input.bytes.byteLength) return input.offset;
  const result = await input.handle.read(
    input.bytes,
    input.offset,
    input.bytes.byteLength - input.offset,
    input.offset,
  );
  return result.bytesRead === 0
    ? input.offset
    : readChunk({ ...input, offset: input.offset + result.bytesRead });
};

const readOpened = async (
  handle: Awaited<ReturnType<typeof open>>,
  signal: AbortSignal,
): Promise<Uint8Array> => {
  const bytes = Buffer.alloc(MAX_EXECUTION_FILE_READ_BYTES + 1);
  const length = await readChunk({ bytes, handle, offset: 0, signal });
  if (length > MAX_EXECUTION_FILE_READ_BYTES) {
    throw policyError("file_too_large", "The file exceeds its read bound.");
  }
  return bytes.subarray(0, length);
};

const verifyOpenedIdentity = async (
  handle: Awaited<ReturnType<typeof open>>,
  before: BigIntStats,
): Promise<BigIntStats> => {
  const opened = await handle.stat({ bigint: true });
  if (!opened.isFile() || !sameFile(before, opened)) {
    throw policyError("file_changed", "The file changed before it was read.");
  }
  return opened;
};

type ReadVerifiedInput = {
  readonly before: BigIntStats;
  readonly handle: Awaited<ReturnType<typeof open>>;
  readonly signal: AbortSignal;
  readonly target: string;
};

const readVerifiedHandle = async (
  input: ReadVerifiedInput,
): Promise<Uint8Array> => {
  const opened = await verifyOpenedIdentity(input.handle, input.before);
  const bytes = await readOpened(input.handle, input.signal);
  const after = await input.handle.stat({ bigint: true });
  const pathAfter = await lstat(input.target, { bigint: true });
  if (!sameFile(opened, after) || !sameFile(after, pathAfter)) {
    throw policyError("file_changed", "The file changed while it was read.");
  }
  return bytes;
};

const readStableFile = async (
  identity: ExecutionInstanceLaunchIdentity,
  relativePath: string,
  signal: AbortSignal,
): Promise<Uint8Array> => {
  const path = resolveTarget(identity.rootPath, relativePath);
  const before = await verifyComponent(identity.rootPath, path.segments, 0);
  if (before.size > BigInt(MAX_EXECUTION_FILE_READ_BYTES)) {
    throw policyError("file_too_large", "The file exceeds its read bound.");
  }
  const canonicalRoot = await realpath(identity.rootPath);
  if ((await realpath(path.target)) !== resolve(canonicalRoot, relativePath)) {
    throw policyError("path_invalid", "The file path is not canonical.");
  }
  const handle = await open(
    path.target,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    return await readVerifiedHandle({
      before,
      handle,
      signal,
      target: path.target,
    });
  } finally {
    await handle.close();
  }
};

type ExecutionFileReaderServices = {
  readonly database: Pick<
    NodeDatabaseResource,
    | "claimPreparedExecutionFileRead"
    | "prepareExecutionFileRead"
    | "readExecutionInstanceLaunchIdentity"
    | "settleExecutionFileRead"
  >;
  readonly inspector: RepositoryInspector["Service"];
  readonly readFile?: (
    identity: ExecutionInstanceLaunchIdentity,
    relativePath: string,
    signal: AbortSignal,
  ) => Promise<Uint8Array>;
};

const operationResult = (
  prepared: ExecutionFileReadResult,
  operation: ExecutionFileReadResult["operation"],
): ExecutionFileReadResult => ({ ...prepared, operation });

const settle = (
  services: ExecutionFileReaderServices,
  prepared: ExecutionFileReadResult,
  settlement: ExecutionFileReadSettlement,
) =>
  services.database
    .settleExecutionFileRead(prepared.operation.id, settlement)
    .pipe(Effect.map((operation) => operationResult(prepared, operation)));

const settleUnknown = (
  services: ExecutionFileReaderServices,
  prepared: ExecutionFileReadResult,
) => settle(services, prepared, { state: "outcome_unknown" });

const readOutcome = (
  services: ExecutionFileReaderServices,
  identity: ExecutionInstanceLaunchIdentity,
  relativePath: string,
) =>
  Effect.tryPromise({
    catch: mapFileError,
    try: (signal) =>
      (services.readFile ?? readStableFile)(identity, relativePath, signal),
  }).pipe(Effect.result, Effect.timeoutOption(FILE_READ_DEADLINE_MS));

const settleReadOutcome = Effect.fn("ExecutionFileReader.settleOutcome")(
  function* (
    services: ExecutionFileReaderServices,
    prepared: ExecutionFileReadResult,
    outcome: Effect.Success<ReturnType<typeof readOutcome>>,
  ) {
    if (outcome._tag === "None")
      return yield* settleUnknown(services, prepared);
    if (outcome.value._tag === "Failure") {
      return yield* settle(services, prepared, {
        failure: outcome.value.failure.failure,
        state: "failed",
      });
    }
    const bytes = outcome.value.success;
    const digest = createHash("sha256").update(bytes).digest("hex");
    return { bytes, contentDigest: `sha256:${digest}` as const };
  },
);

const performRead = Effect.fn("ExecutionFileReader.perform")(function* (input: {
  readonly identity: ExecutionInstanceLaunchIdentity;
  readonly prepared: ExecutionFileReadResult;
  readonly relativePath: string;
  readonly services: ExecutionFileReaderServices;
}) {
  const outcome = yield* readOutcome(
    input.services,
    input.identity,
    input.relativePath,
  );
  const read = yield* settleReadOutcome(
    input.services,
    input.prepared,
    outcome,
  );
  if (!("bytes" in read)) return read;
  yield* input.services.inspector.revalidate(input.identity);
  return yield* settle(input.services, input.prepared, {
    ...read,
    state: "succeeded",
  });
});

const dispatchPreparedRead = Effect.fn("ExecutionFileReader.dispatch")(
  function* (
    services: ExecutionFileReaderServices,
    parameters: ExecutionFileReadParameters,
    prepared: ExecutionFileReadResult,
  ): Effect.fn.Return<ExecutionFileReadResult, NodeRuntimeError> {
    const identity =
      yield* services.database.readExecutionInstanceLaunchIdentity(
        parameters.instanceId,
      );
    yield* services.inspector.revalidate(identity);
    const claim = yield* services.database.claimPreparedExecutionFileRead(
      prepared.operation.id,
    );
    if (claim.kind !== "claimed") {
      return operationResult(prepared, claim.operation);
    }
    return yield* performRead({
      identity,
      prepared,
      relativePath: claim.relativePath,
      services,
    });
  },
);

const runExecutionFileRead = Effect.fn("ExecutionFileReader.run")(function* (
  services: ExecutionFileReaderServices,
  parameters: ExecutionFileReadParameters,
): Effect.fn.Return<ExecutionFileReadResult, NodeRuntimeError> {
  const prepared = yield* services.database.prepareExecutionFileRead({
    parameters,
    requestDigest: executionFileReadRequestDigest(parameters),
  });
  if (prepared.operation.state !== "prepared") return prepared;
  return yield* Effect.onExit(
    dispatchPreparedRead(services, parameters, prepared),
    (exit) =>
      Exit.isSuccess(exit)
        ? Effect.void
        : settleUnknown(services, prepared).pipe(Effect.asVoid),
  );
});

export class ExecutionFileReader extends Context.Service<
  ExecutionFileReader,
  {
    readonly read: (
      parameters: ExecutionFileReadParameters,
    ) => Effect.Effect<ExecutionFileReadResult, NodeRuntimeError>;
  }
>()("@maiaos/node/execution/ExecutionFileReader") {
  static readonly layer = (services: ExecutionFileReaderServices) =>
    Layer.succeed(
      ExecutionFileReader,
      ExecutionFileReader.of({
        read: (parameters) => runExecutionFileRead(services, parameters),
      }),
    );
}
