import { Buffer } from "node:buffer";

import type {
  ExecutionCommandOperation,
  ExecutionCommandRunParameters,
  ExecutionCommandRunResult,
} from "@maiaos/protocol/execution-candidate";
import { MAX_EXECUTION_COMMAND_OUTPUT_BYTES } from "@maiaos/protocol/execution-candidate";
import { Context, Effect, Exit, Layer, Stream } from "effect";

import type { RepositoryInspector } from "../project-workspace/repository/inspector.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";
import type {
  ManagedProcess,
  ProcessCleanupOutcome,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "../runtime/process/resource/contract.js";
import type { NodeDatabaseResource } from "../storage/node-database.js";

import type { ExecutionInstanceLaunchIdentity } from "./instance-storage.js";
import type { ExecutionCommandClaim } from "./operation-storage.js";
import { executionCommandRunRequestDigest } from "./request-digest.js";

const EXECUTION_COMMAND_DEADLINE_MS = 5000;
const nullValue: null = JSON.parse("null");

const executionCommandLimits = {
  maximumCpuTimeMilliseconds: EXECUTION_COMMAND_DEADLINE_MS,
  maximumMemoryBytes: 512 * 1024 * 1024,
  maximumProcessCount: 32,
  maximumWallTimeMilliseconds: EXECUTION_COMMAND_DEADLINE_MS,
} as const;

const executionCommandStreamLimits = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 1024,
  maximumPendingOutputBytes: MAX_EXECUTION_COMMAND_OUTPUT_BYTES,
} as const;

const executionCommandEnvironment = (): NodeJS.ProcessEnv => {
  const environment: NodeJS.ProcessEnv = {};
  environment.LANG = "C";
  environment.LC_ALL = "C";
  environment.NO_COLOR = "1";
  environment.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
  return environment;
};

type ExecutionCommandServices = {
  readonly database: Pick<
    NodeDatabaseResource,
    | "claimPreparedExecutionCommand"
    | "prepareExecutionCommand"
    | "readExecutionInstanceLaunchIdentity"
    | "settleExecutionCommand"
  >;
  readonly inspector: RepositoryInspector["Service"];
  readonly manager: ProcessResourceManagerService;
};

type OutputChunk = {
  readonly bytes: Uint8Array;
  readonly stream: "stderr" | "stdout";
};

type OutputAccumulator = {
  readonly stderr: Buffer[];
  readonly stdout: Buffer[];
  totalBytes: number;
};

const outputLimitError = () =>
  makeNodeRuntimeError(
    "frame_too_large",
    "The execution command output exceeds its resource bound.",
  );

const collectProcessOutput = Effect.fn("ExecutionCommand.collectOutput")(
  function* (process_: ManagedProcess) {
    const output = process_.standardOutput.pipe(
      Stream.map((bytes): OutputChunk => ({ bytes, stream: "stdout" })),
      Stream.merge(
        process_.standardError.pipe(
          Stream.map((bytes): OutputChunk => ({ bytes, stream: "stderr" })),
        ),
      ),
    );
    return yield* Stream.runFoldEffect(
      output,
      (): OutputAccumulator => ({ stderr: [], stdout: [], totalBytes: 0 }),
      (accumulator, chunk) => {
        const totalBytes = accumulator.totalBytes + chunk.bytes.byteLength;
        if (totalBytes > MAX_EXECUTION_COMMAND_OUTPUT_BYTES) {
          return Effect.fail(outputLimitError());
        }
        accumulator.totalBytes = totalBytes;
        accumulator[chunk.stream].push(Buffer.from(chunk.bytes));
        return Effect.succeed(accumulator);
      },
    );
  },
);

const launchRequest = (
  parameters: ExecutionCommandRunParameters,
  claim: Extract<ExecutionCommandClaim, { readonly kind: "claimed" }>,
  identity: ExecutionInstanceLaunchIdentity,
): ProcessResourceLaunchRequest => ({
  arguments_: claim.arguments_,
  environment: executionCommandEnvironment(),
  executable: claim.executable,
  limits: executionCommandLimits,
  owner: {
    commandId: parameters.commandId,
    kind: "execution-command",
    workspaceId: identity.workspaceId,
  },
  repositoryAuthority: {
    gitCommonDevice: identity.gitCommonDirectoryIdentity.device.toString(),
    gitCommonDirectory: identity.gitCommonDirectory,
    gitCommonInode: identity.gitCommonDirectoryIdentity.inode.toString(),
    rootDevice: identity.rootIdentity.device.toString(),
    rootInode: identity.rootIdentity.inode.toString(),
    rootPath: identity.rootPath,
  },
  standardInput: "ignore",
  streamLimits: executionCommandStreamLimits,
  workingDirectory: identity.rootPath,
});

const terminateCleanly = Effect.fn("ExecutionCommand.terminate")(function* (
  process_: ManagedProcess,
): Effect.fn.Return<ProcessCleanupOutcome, NodeRuntimeError> {
  if (process_.control !== "process") {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The execution command received invalid Terminal control authority.",
      ),
    );
  }
  return yield* process_.terminate;
});

const runManagedCommand = Effect.fn("ExecutionCommand.runManaged")(function* (
  manager: ProcessResourceManagerService,
  request: ProcessResourceLaunchRequest,
) {
  const process_ = yield* manager.spawn(request);
  const [output, exit] = yield* Effect.all(
    [collectProcessOutput(process_), process_.exit],
    { concurrency: 2 },
  );
  const cleanup = yield* terminateCleanly(process_);
  return { cleanup, exit, output } as const;
});

const operationResult = (
  prepared: ExecutionCommandRunResult,
  operation: ExecutionCommandOperation,
): ExecutionCommandRunResult => ({ ...prepared, operation });

const settleUnknown = (
  services: ExecutionCommandServices,
  prepared: ExecutionCommandRunResult,
) =>
  services.database
    .settleExecutionCommand(prepared.operation.id, {
      state: "outcome_unknown",
    })
    .pipe(Effect.map((operation) => operationResult(prepared, operation)));

const settleManagedResult = Effect.fn("ExecutionCommand.settleManaged")(
  function* (
    services: ExecutionCommandServices,
    prepared: ExecutionCommandRunResult,
    managed: Effect.Success<ReturnType<typeof runManagedCommand>>,
  ) {
    if (managed.cleanup.state !== "clean" || managed.exit.state !== "exited") {
      return yield* settleUnknown(services, prepared);
    }
    const succeeded =
      managed.exit.code === 0 && managed.exit.signal === nullValue;
    const operation = yield* services.database.settleExecutionCommand(
      prepared.operation.id,
      {
        exit: managed.exit,
        state: succeeded ? "succeeded" : "failed",
        stderr: Buffer.concat(managed.output.stderr),
        stdout: Buffer.concat(managed.output.stdout),
      },
    );
    return operationResult(prepared, operation);
  },
);

const repositoryIdentity = Effect.fn("ExecutionCommand.repositoryIdentity")(
  function* (services: ExecutionCommandServices, instanceId: string) {
    const identity =
      yield* services.database.readExecutionInstanceLaunchIdentity(instanceId);
    yield* services.inspector.revalidate(identity);
    return identity;
  },
);

const runClaimedCommand = (
  services: ExecutionCommandServices,
  request: ProcessResourceLaunchRequest,
) =>
  Effect.scoped(runManagedCommand(services.manager, request)).pipe(
    Effect.timeoutOrElse({
      duration: EXECUTION_COMMAND_DEADLINE_MS,
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "The execution command exceeded its deadline.",
          ),
        ),
    }),
    Effect.result,
  );

const dispatchPreparedCommand = Effect.fn("ExecutionCommand.dispatch")(
  function* (
    services: ExecutionCommandServices,
    parameters: ExecutionCommandRunParameters,
    prepared: ExecutionCommandRunResult,
  ): Effect.fn.Return<ExecutionCommandRunResult, NodeRuntimeError> {
    const identity = yield* repositoryIdentity(services, parameters.instanceId);
    const claim = yield* services.database.claimPreparedExecutionCommand(
      prepared.operation.id,
    );
    if (claim.kind !== "claimed") {
      return operationResult(prepared, claim.operation);
    }
    const managed = yield* runClaimedCommand(
      services,
      launchRequest(parameters, claim, identity),
    );
    if (managed._tag === "Failure") {
      return yield* settleUnknown(services, prepared);
    }
    return yield* settleManagedResult(services, prepared, managed.success);
  },
);

const runExecutionCommand = Effect.fn("ExecutionCommand.run")(function* (
  services: ExecutionCommandServices,
  parameters: ExecutionCommandRunParameters,
): Effect.fn.Return<ExecutionCommandRunResult, NodeRuntimeError> {
  const prepared = yield* services.database.prepareExecutionCommand({
    parameters,
    requestDigest: executionCommandRunRequestDigest(parameters),
  });
  if (prepared.operation.state !== "prepared") return prepared;
  return yield* Effect.onExit(
    dispatchPreparedCommand(services, parameters, prepared),
    (exit) =>
      Exit.isSuccess(exit)
        ? Effect.void
        : settleUnknown(services, prepared).pipe(Effect.asVoid),
  );
});

export class ExecutionCommandRunner extends Context.Service<
  ExecutionCommandRunner,
  {
    readonly run: (
      parameters: ExecutionCommandRunParameters,
    ) => Effect.Effect<ExecutionCommandRunResult, NodeRuntimeError>;
  }
>()("@maiaos/node/execution/ExecutionCommandRunner") {
  static readonly layer = (services: ExecutionCommandServices) =>
    Layer.succeed(
      ExecutionCommandRunner,
      ExecutionCommandRunner.of({
        run: (parameters) => runExecutionCommand(services, parameters),
      }),
    );
}
