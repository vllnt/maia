import { Deferred, Effect, FiberSet, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ManagedOrdinaryProcess,
  ProcessResourceLaunchRequest,
} from "../../runtime/process/resource/index.js";
import type { SessionConversation } from "../conversation/index.js";

import {
  type AcpPeer,
  applyConfigOptions,
  type Channel,
  confirmReadMode,
  connectAcpClient,
  onPermission,
  onUpdate,
  type OpenInput,
  openWithSignIn,
  promptRun,
  requireAcpReadMode,
  type State,
  STOP_WINDOW,
  supervise,
  untilFatal,
  type Updates,
} from "./conversation/index.js";
import {
  acpLaunchRequest,
  acpTemporaryFolder,
  prepareAcpTemporaryFolder,
} from "./launch/index.js";
import { acpDarwinSeatbelt } from "./seatbelt.js";
export {
  type AcpExecutorDependencies,
  permissionResponse,
  requireAcpReadMode,
} from "./conversation/index.js";

/** The launch request; on macOS, under the Seatbelt profile of its worktree and read denials (ACP-2). */
const launchRequestOf = (
  { activation, dependencies, entry }: OpenInput,
  executable: string,
  temporary: string,
): Effect.Effect<ProcessResourceLaunchRequest, NodeRuntimeError> => {
  const request = acpLaunchRequest({
    activation,
    base: dependencies.environment,
    entry,
    executable,
    ...(dependencies.readDenials === undefined
      ? {}
      : { readDenials: dependencies.readDenials }),
    temporary,
  });
  return (dependencies.platform ?? process.platform) === "darwin"
    ? Effect.map(
        acpDarwinSeatbelt(
          dependencies.fileSystem,
          request.workingDirectory,
          request.readDenials ?? [],
        ),
        (darwinSeatbelt) => ({ ...request, darwinSeatbelt }),
      )
    : Effect.succeed(request);
};

/** Launches the approved executable through the process manager, for an entry that declares a read mode. */
const launch = Effect.fn("Acp.launch")(function* (input: OpenInput) {
  const { activation, dependencies, entry } = input;
  yield* requireAcpReadMode(entry, dependencies.platform);
  const executable = yield* dependencies.resolveExecutable();
  const temporary = acpTemporaryFolder(entry, activation);
  yield* prepareAcpTemporaryFolder(dependencies.fileSystem, temporary);
  const spawned = yield* dependencies.manager.spawn(
    yield* launchRequestOf(input, executable, temporary),
  );
  if (spawned.control !== "process" || spawned.standardInput === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        `The ${entry.id} executor process has no piped input.`,
      ),
    );
  return { spawned, standardInput: spawned.standardInput };
});

/** The SDK connection on the process's stdio, with the adapter's handlers. */
const connect = (
  input: OpenInput,
  { fatal, state }: Pick<Updates, "fatal" | "state">,
  { spawned, standardInput }: Effect.Success<ReturnType<typeof launch>>,
) => {
  const { activation, dependencies, entry, items } = input;
  return connectAcpClient(
    { input: standardInput, output: spawned.standardOutput },
    {
      permission: onPermission(state, {
        activation,
        entry,
        ...(dependencies.approvals === undefined
          ? {}
          : { approvals: dependencies.approvals }),
        ...(items === undefined ? {} : { items }),
      }),
      update: onUpdate({
        entry,
        fatal,
        ...(items === undefined ? {} : { items }),
        state,
      }),
    },
  );
};

/** The handshake, requested model/effort config options, then the entry's read mode. */
const openInReadMode = Effect.fn("Acp.openInReadMode")(function* (
  peer: AcpPeer,
  input: OpenInput,
  { fatal, state }: Pick<Updates, "fatal" | "state">,
) {
  const handshaken = yield* openWithSignIn(peer, input, fatal);
  state.sessionId = handshaken.opened.sessionId;
  const configured = yield* untilFatal(
    fatal,
    applyConfigOptions(peer, input, handshaken.opened),
  );
  if (configured.model !== undefined) state.model = configured.model;
  yield* untilFatal(
    fatal,
    confirmReadMode(peer, input.entry, {
      ...handshaken.opened,
      configOptions: configured.configOptions,
      state,
    }),
  );
  state.readModeArmed = true;
  return handshaken;
});

/** The conversation the scheduler drives, bound to the open ACP session. */
const conversationOf = (
  channel: Channel,
  version: string | undefined,
): SessionConversation => ({
  binding: {
    runtimeSessionId: channel.sessionId,
    runtimeThreadId: channel.sessionId,
  },
  ...(version === undefined ? {} : { executableVersion: version }),
  failure: Deferred.await(channel.fatal),
  prompt: (turn) => promptRun(channel, turn),
});

/** Scope finalizers discard cleanup outcomes; a native-resume handoff requires positive proof. */
const cleanupResumeRefusal = Effect.fn("Acp.cleanupResumeRefusal")(function* (
  spawned: ManagedOrdinaryProcess,
  state: State,
  error: NodeRuntimeError,
) {
  if (error.code !== "native_resume_unavailable")
    return yield* Effect.fail(error);
  state.closing = true;
  const cleanup = yield* spawned.terminate;
  return yield* Effect.fail(
    cleanup.state === "clean"
      ? error
      : makeNodeRuntimeError(
          "resource_cleanup_failed",
          "The ACP agent could not prove cleanup after refusing native resume.",
        ),
  );
});

const initialState = (): State => ({
  closing: false,
  messages: 0,
  readModeArmed: false,
  titles: new Map(),
});

/**
 * One Session's conversation with an ACP agent: Maia launches the approved
 * executable, speaks ACP over its stdio through the official SDK, sends each
 * turn as `session/prompt`, holds every permission request for a person,
 * cancels on interrupt and loads the recorded session on a resume.
 */
export const openAcpConversation = Effect.fn("Acp.open")(function* (
  input: OpenInput,
): Effect.fn.Return<SessionConversation, NodeRuntimeError, Scope.Scope> {
  const launched = yield* launch(input);
  const state = initialState();
  const fatal = yield* Deferred.make<never, NodeRuntimeError>();
  const runFork = yield* FiberSet.makeRuntime();
  const updates = { entry: input.entry, fatal, state };
  const peer = yield* connect(input, updates, launched);
  yield* supervise(updates, launched.spawned, peer);
  const open = yield* openInReadMode(peer, input, { fatal, state }).pipe(
    Effect.catch((error) =>
      cleanupResumeRefusal(launched.spawned, state, error),
    ),
  );
  return conversationOf(
    {
      entry: input.entry,
      fatal,
      fork: (effect) => Effect.sync(() => runFork(effect)),
      ...(input.items === undefined ? {} : { items: input.items }),
      peer,
      sessionId: open.opened.sessionId,
      signedIn: input.signedIn,
      state,
      stopWindow: input.dependencies.stopWindow ?? STOP_WINDOW,
    },
    open.version,
  );
});
