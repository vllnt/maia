import { join } from "node:path";

import { Effect, type FileSystem, Redacted } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ProcessResourceLaunchRequest } from "../../runtime/process/resource/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";
import {
  GATEWAY_API_KEY_VARIABLE,
  GATEWAY_PROVIDER_ID,
  type GatewayLaunch,
} from "../gateway/index.js";

/** The executors that run official Pi RPC, by the process owner kind each launches as (D-447). */
export const PI_EXECUTOR_OWNER_KINDS = {
  ["maia-agent"]: "maia-agent-session",
} as const;

export type PiExecutorId = keyof typeof PI_EXECUTOR_OWNER_KINDS;
export type PiExecutorOwnerKind =
  (typeof PI_EXECUTOR_OWNER_KINDS)[PiExecutorId];

/** What the approved executable needs before the RPC arguments. */
export type PiExecutable = {
  readonly executable: string;
  readonly prefixArguments: readonly string[];
};

const limits = {
  maximumCpuTimeMilliseconds: 12 * 60 * 60 * 1000,
  maximumMemoryBytes: 4 * 1024 * 1024 * 1024,
  maximumProcessCount: 64,
  maximumWallTimeMilliseconds: 24 * 60 * 60 * 1000,
} as const;

const streamLimits = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 64 * 1024,
  maximumPendingOutputBytes: 1024 * 1024,
} as const;

/** The Session's own folders under the Node's private root, kept across resumes. */
export const piExecutorFolders = (
  executorId: PiExecutorId,
  activation: Pick<
    ExecutorSessionActivationInput,
    "nodePrivateRoot" | "sessionId"
  >,
) => {
  const root = join(
    activation.nodePrivateRoot,
    "harness",
    executorId,
    activation.sessionId,
  );
  return { home: join(root, "home"), root, temporary: join(root, "tmp") };
};

/**
 * Pi's model file for the gateway: one provider whose key Pi reads from the
 * variable alone, so the file holds no secret.
 */
export const piGatewayModels = (gateway: GatewayLaunch, model: string) => ({
  providers: {
    [GATEWAY_PROVIDER_ID]: {
      api: "anthropic-messages",
      apiKey: `$${GATEWAY_API_KEY_VARIABLE}`,
      baseUrl: gateway.baseUrl,
      models: [{ id: model }],
    },
  },
});

const fileFailure = () =>
  makeNodeRuntimeError(
    "path_invalid",
    "The Pi executor's private Session folders could not be prepared.",
  );

/** Creates the Session's private home and temporary folder and writes its model file. */
export const preparePiExecutorHome = Effect.fn("PiExecutor.prepareHome")(
  function* (
    fileSystem: FileSystem.FileSystem,
    folders: ReturnType<typeof piExecutorFolders>,
    models: unknown,
  ): Effect.fn.Return<void, NodeRuntimeError> {
    const agent = join(folders.home, "agent");
    yield* Effect.forEach(
      [folders.root, folders.home, agent, folders.temporary],
      (path) =>
        fileSystem
          .makeDirectory(path, { mode: 0o700, recursive: true })
          .pipe(Effect.andThen(fileSystem.chmod(path, 0o700))),
      { discard: true },
    ).pipe(Effect.mapError(fileFailure));
    const file = join(agent, "models.json");
    yield* fileSystem
      .writeFileString(file, `${JSON.stringify(models)}\n`, { mode: 0o600 })
      .pipe(
        Effect.andThen(fileSystem.chmod(file, 0o600)),
        Effect.mapError(fileFailure),
      );
  },
);

/** The variables a Pi executor launch carries: a fixed list, the Node's `PATH` and the gateway key. */
const launchEnvironment = (input: {
  readonly base: Readonly<NodeJS.ProcessEnv>;
  readonly folders: ReturnType<typeof piExecutorFolders>;
  readonly gateway: GatewayLaunch;
}): NodeJS.ProcessEnv => ({
  ["HOME"]: input.folders.home,
  ["LANG"]: "C.UTF-8",
  ["MAIA_HOME"]: input.folders.home,
  ...(input.base.PATH === undefined ? {} : { ["PATH"]: input.base.PATH }),
  [GATEWAY_API_KEY_VARIABLE]: Redacted.value(input.gateway.key),
  ["PI_OFFLINE"]: "1",
  ["PI_SKIP_VERSION_CHECK"]: "1",
  ["TMPDIR"]: input.folders.temporary,
});

type LaunchInput = {
  readonly activation: ExecutorSessionActivationInput;
  readonly base: Readonly<NodeJS.ProcessEnv>;
  readonly executable: PiExecutable;
  readonly executorId: PiExecutorId;
  readonly folders: ReturnType<typeof piExecutorFolders>;
  readonly gateway: GatewayLaunch;
  readonly model: string;
  readonly readDenials?: readonly string[];
};

const launchArguments = (input: LaunchInput): readonly string[] => [
  ...input.executable.prefixArguments,
  "agent",
  "--rpc",
  "--model",
  `${GATEWAY_PROVIDER_ID}/${input.model}`,
  ...(input.activation.request.kind === "resume" ? ["--continue"] : []),
];

/**
 * `<maia> agent --rpc` on the gateway's model: Pi's official RPC mode over
 * Maia's kernel, continuing the Session's own Pi session on a resume.
 */
export const piExecutorLaunchRequest = (
  input: LaunchInput,
): ProcessResourceLaunchRequest => ({
  arguments_: launchArguments(input),
  environment: launchEnvironment(input),
  executable: input.executable.executable,
  limits,
  owner: {
    commandId: input.activation.commandId,
    kind: PI_EXECUTOR_OWNER_KINDS[input.executorId],
    sessionId: input.activation.sessionId,
    workspaceId: input.activation.workspaceId,
  },
  ...(input.readDenials === undefined || input.readDenials.length === 0
    ? {}
    : { readDenials: input.readDenials }),
  standardInput: "pipe",
  streamLimits,
  workingDirectory: input.activation.workingDirectory,
});
