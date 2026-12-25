import { mkdir } from "node:fs/promises";

import type { Connection } from "@maiaos/protocol";
import { Duration, Effect, FiberSet, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  conversationProcessUsage,
  type SessionConversation,
} from "../../conversation/index.js";
import { resolveProxiedGatewayLaunch } from "../../gateway/index.js";
import {
  prepareWorkerMcp,
  WORKER_MCP_SERVER,
  type WorkerMcpCredential,
} from "../../worker-mcp/index.js";
import {
  codexConfigBudget,
  CodexSessionChannel,
} from "../session-channel/index.js";
import { codexMcpServerNames } from "../session-channel/index.js";
import {
  codexAdmittedMcpServers,
  codexHostApprovalPolicy,
  codexHostLaunch,
  codexLaunchDirectory,
  codexSessionHomeDirectory,
  codexSessionLaunch,
  codexSessionTemporaryDirectory,
} from "../session-launch/index.js";
import {
  requireCodexAccount,
  requireSupportedCodexVersion,
} from "../session-protocol/index.js";
import { acquireCodexSessionProcess } from "../transport/index.js";

import { type OpenInput, openThread } from "./open-thread.js";
import { promptContext, reportBackgroundEnd } from "./prompt-context.js";
import { STOP_TEARDOWN_MS } from "./turn-state.js";
import { prompt } from "./turns.js";
import {
  acquireCheckedProcess,
  acquireSessionFiles,
  profileDenials,
  repositoryInstructionsFor,
  requireCheckedFolders,
  untrustedFoldersFor,
  withCheckedFolders,
  withRealState,
  workerInstructions,
  workerProfile,
} from "./worker-files.js";

const privateDirectory = (path: string) =>
  Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "storage_failed",
        "The Codex Session directory could not be prepared.",
      ),
    try: () => mkdir(path, { mode: 0o700, recursive: true }),
  });

/**
 * A host-authority Session runs on the user's own Codex configuration, so it
 * takes a system-default account: never a gateway or a Maia-managed account
 * folder. It reads no gateway key and makes no Session temp folder.
 */
const hostConnection = Effect.fn("CodexSession.hostConnection")(function* (
  input: OpenInput,
  connection: Connection,
) {
  if (codexHostApprovalPolicy(input.activation) === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The Session's approval policy is not one the Codex app-server defines.",
      ),
    );
  if (connection.configRoot.kind !== "system-default")
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "A host-authority Session runs on the user's own Codex configuration; use a system-default Connection.",
      ),
    );
  return { connection, gateway: undefined };
});

/**
 * The Session's Codex account, or its gateway through its own model proxy.
 * A disabled Connection, of either kind, fails closed.
 */
const requireCodexConnection = Effect.fn("CodexSession.requireConnection")(
  function* (input: OpenInput) {
    const connection = yield* input.dependencies.readConnection(
      input.activation.executor.connectionId,
    );
    if (
      (connection.executor !== "codex-cli" &&
        (input.activation.hostAuthority !== undefined ||
          connection.executor !== "gateway")) ||
      connection.state !== "enabled"
    )
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "The Session's Codex connection is not enabled.",
        ),
      );
    if (input.activation.hostAuthority !== undefined)
      return yield* hostConnection(input, connection);
    const gateway = yield* resolveProxiedGatewayLaunch(connection, input);
    yield* privateDirectory(codexSessionTemporaryDirectory(input.activation));
    if (gateway !== undefined)
      yield* privateDirectory(codexSessionHomeDirectory(input.activation));
    else if (connection.configRoot.kind === "maia-managed")
      yield* privateDirectory(connection.configRoot.path);
    return { connection, gateway };
  },
);

const handshake = Effect.fn("CodexSession.handshake")(function* (
  channel: CodexSessionChannel,
  maiaVersion: string,
) {
  const initialized = yield* channel.request({
    method: "initialize",
    params: {
      clientInfo: {
        name: "maia_node",
        title: "Maia Node",
        version: maiaVersion,
      },
    },
  });
  const version = yield* requireSupportedCodexVersion(initialized);
  channel.notify("initialized", {});
  yield* requireCodexAccount(
    yield* channel.request({
      method: "account/read",
      params: { refreshToken: false },
    }),
  );
  return version;
});

type PreparedLaunch = Omit<
  Parameters<typeof codexSessionLaunch>[0],
  "disabledMcpServers"
>;

/** A short-lived app-server names the MCP servers from its configuration; nothing starts them. */
const discoverMcpServers = (input: OpenInput, launch: PreparedLaunch) =>
  Effect.scoped(
    Effect.gen(function* () {
      const owned = yield* acquireCheckedProcess(
        input,
        codexSessionLaunch({ ...launch, disabledMcpServers: [] }),
      );
      const channel = new CodexSessionChannel(owned.transport);
      yield* handshake(channel, input.dependencies.maiaVersion);
      /*
       * Names from the configuration alone: listing the servers' status
       * starts each one and returns its whole tool catalog, which a large
       * server pushes past any exchange's bound.
       */
      return yield* codexMcpServerNames(
        yield* channel.request({
          budget: codexConfigBudget,
          method: "config/read",
          params: { cwd: codexLaunchDirectory(input.activation) },
        }),
      );
    }),
  );

const prepareLaunch = Effect.fn("CodexSession.prepareLaunch")(function* (
  input: OpenInput,
) {
  const { connection, gateway } = yield* requireCodexConnection(input);
  const resolved = yield* input.dependencies.resolveExecutable();
  const denials = yield* profileDenials(input);
  const repositoryInstructions = yield* repositoryInstructionsFor(input);
  const leasedPorts = yield* input.dependencies.leasedPorts?.(
    input.activation.sessionId,
  ) ?? Effect.succeed([]);
  return {
    ...resolved,
    activation: input.activation,
    base: input.dependencies.environment,
    connection,
    ...(gateway === undefined ? {} : { gateway }),
    leasedPorts,
    profile: {
      ...workerProfile(input, resolved.executable, denials),
      ...workerInstructions(input, repositoryInstructions),
    },
    untrustedFolders: untrustedFoldersFor(input),
  };
});

const workerMcpFor = Effect.fn("CodexSession.workerMcp")(function* (
  input: OpenInput,
  credential: undefined | WorkerMcpCredential,
  mcpServers: readonly string[],
) {
  if (mcpServers.includes(WORKER_MCP_SERVER))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The account already declares Maia's reserved worker MCP server.",
      ),
    );
  return yield* prepareWorkerMcp({
    credential,
    ...(input.dependencies.workerCli === undefined
      ? {}
      : { cli: input.dependencies.workerCli }),
    temporaryDirectory: codexSessionTemporaryDirectory(input.activation),
    worktree: input.activation.workingDirectory,
  });
});

/** The launch's credential file and origin; none when the Node composes no credentials. */
const launchCredential = (input: OpenInput) =>
  input.dependencies.sessionCredential?.(input.activation.sessionId) ??
  Effect.undefined;

/** Maia's worker MCP server for a host Session, when the Node issues credentials. */
const hostWorkerMcp = Effect.fn("CodexSession.hostWorkerMcp")(function* (
  input: OpenInput,
) {
  if (input.dependencies.sessionCredential === undefined) return;
  const credential = yield* launchCredential(input);
  yield* privateDirectory(codexSessionTemporaryDirectory(input.activation));
  return yield* workerMcpFor(input, credential, []);
});

/**
 * A host-authority launch: Maia's worker MCP server reading the Session's
 * own credential file (G1), but no gateway key or MCP discovery; the user's
 * own configuration stays unchanged. The capacity gate admits it first, when
 * the Node supplies one.
 */
const launchHostProcess = Effect.fn("CodexSession.launchHost")(function* (
  input: OpenInput,
) {
  yield* requireCodexConnection(input);
  const workerMcp = yield* hostWorkerMcp(input);
  const owned = yield* acquireCodexSessionProcess(
    input.dependencies.manager,
    codexHostLaunch({
      activation: input.activation,
      base: input.dependencies.environment,
      ...(yield* input.dependencies.resolveExecutable()),
      ...(workerMcp === undefined ? {} : { workerMcp }),
    }),
  );
  return {
    channel: new CodexSessionChannel(
      owned.transport,
      codexAdmittedMcpServers(input.activation, workerMcp !== undefined),
      true,
    ),
    gateway: undefined,
    owned,
  };
});

const launchCodexProcess = Effect.fn("CodexSession.launch")(function* (
  input: OpenInput,
) {
  if (input.activation.hostAuthority !== undefined)
    return yield* launchHostProcess(input);
  const launch = yield* prepareLaunch(input);
  yield* acquireSessionFiles(input.dependencies.fileSystem, launch.profile);
  const mcpServers = yield* discoverMcpServers(input, launch);
  // Discovery starts no thread and gets no credential.
  const workerMcp = yield* workerMcpFor(
    input,
    yield* launchCredential(input),
    mcpServers,
  );
  const owned = yield* acquireCheckedProcess(
    input,
    codexSessionLaunch({
      ...launch,
      disabledMcpServers: mcpServers,
      ...(workerMcp === undefined ? {} : { workerMcp }),
    }),
  );
  return {
    channel: new CodexSessionChannel(
      owned.transport,
      codexAdmittedMcpServers(input.activation, workerMcp !== undefined),
    ),
    gateway: launch.gateway,
    owned,
  };
});

/** Ends the worker's process tree, waiting at most the teardown bound; its scope's release reports an unknown cleanup. */
const stopWorkerOf = (
  owned: Effect.Success<ReturnType<typeof launchCodexProcess>>["owned"],
) =>
  owned.process.terminate.pipe(
    Effect.timeoutOption(Duration.millis(STOP_TEARDOWN_MS)),
    Effect.ignore,
  );

/** Request waits live in the conversation's scope, so a stop interrupts them. */
const requestWaits = Effect.fn("CodexSession.requestWaits")(function* () {
  const waits = yield* FiberSet.make();
  const run = yield* FiberSet.runtime(waits)();
  return {
    clear: FiberSet.clear(waits),
    run: (effect: Effect.Effect<void>) => {
      run(effect);
    },
  };
});

const observeProcess = (
  channel: CodexSessionChannel,
  owned: Effect.Success<ReturnType<typeof launchCodexProcess>>["owned"],
) =>
  owned.process.latestSnapshot.pipe(
    Effect.map((snapshot) => ({
      activity: channel.activity(),
      process: conversationProcessUsage(snapshot),
    })),
  );

/** Opens one Codex app-server thread for a durable Maia Session. */
export const openCodexConversation = Effect.fn("CodexSession.open")(function* (
  opened: OpenInput,
): Effect.fn.Return<SessionConversation, NodeRuntimeError, Scope.Scope> {
  const input = yield* withCheckedFolders(yield* withRealState(opened));
  const { activation, dependencies } = input;
  const { channel, gateway, owned } = yield* launchCodexProcess(input);
  const executableVersion = yield* handshake(channel, dependencies.maiaVersion);
  yield* requireCheckedFolders(input);
  const thread = yield* openThread(channel, activation);
  channel.startIdle();
  const context = promptContext({
    channel,
    gateway: gateway !== undefined,
    input,
    requests: yield* requestWaits(),
    stopWorker: stopWorkerOf(owned),
    thread,
  });
  channel.observeIdle(reportBackgroundEnd.bind(undefined, context));
  const { openedModel, threadId } = thread;
  return {
    binding: { runtimeSessionId: threadId, runtimeThreadId: threadId },
    executableVersion,
    failure: Effect.raceFirst(channel.failure(), gateway?.lost ?? Effect.never),
    observe: observeProcess(channel, owned),
    ...(openedModel === undefined ? {} : { openedModel }),
    prompt: (request) => prompt(context, request),
  };
});
