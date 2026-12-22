import { Deferred, Effect, Schema, type Scope, Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  makeProcessExitError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ManagedProcessInput } from "../../runtime/process/resource/index.js";
import type { SessionItemSink } from "../../session/stream/index.js";
import type {
  ConversationPromptRun,
  ConversationSettlement,
  ExecutorSessionActivationInput,
  SessionConversation,
} from "../conversation/index.js";
import { resolveGatewayLaunch } from "../gateway/index.js";

import {
  piExecutorFolders,
  type PiExecutorId,
  piExecutorLaunchRequest,
  piGatewayModels,
  preparePiExecutorHome,
} from "./launch.js";
import {
  type Channel,
  encoder,
  frameFault,
  type PiExecutorDependencies,
  readOutput,
  request,
  settleTurn,
  transportFault,
  untilFatal,
} from "./output.js";
import type { PiResponse } from "./records.js";
export { type PiExecutorDependencies } from "./output.js";

/** A process that ends while Maia still holds the conversation fails it and its turn. */
const failOnEnd = (channel: Channel, error: NodeRuntimeError) =>
  Effect.suspend(() => {
    if (channel.state.closing) return Effect.void;
    const turn = channel.state.turn;
    channel.state.turn = undefined;
    return Deferred.fail(channel.fatal, error).pipe(
      Effect.andThen(
        turn === undefined ? Effect.void : Deferred.fail(turn.settled, error),
      ),
      Effect.asVoid,
    );
  });

const stateSchema = Schema.Struct({ sessionId: Schema.String });
const decodeState = Schema.decodeUnknownEffect(stateSchema);

/** Opens the channel's one turn; Maia refuses a second turn while one runs. */
const beginTurn = (channel: Channel, turnId: string) =>
  Effect.gen(function* () {
    if (channel.state.turn !== undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "already_running",
          "The Pi executor is already running a turn.",
        ),
      );
    const settled = yield* Deferred.make<
      ConversationSettlement,
      NodeRuntimeError
    >();
    channel.state.turn = { settled, text: "", turnId };
    return settled;
  });

/** Whether Pi handled the prompt itself, as a command, and runs no turn. */
const handledByPi = (response: PiResponse): boolean =>
  typeof response.data === "object" &&
  response.data !== null &&
  Reflect.get(response.data, "disposition") === "handled";

const promptRun = (
  channel: Channel,
  input: {
    readonly message: string;
    readonly requestId: string;
    readonly turnId: string;
  },
) =>
  Effect.gen(function* () {
    const settled = yield* beginTurn(channel, input.turnId);
    const response = yield* request(channel, {
      message: input.message,
      type: "prompt",
    }).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          channel.state.turn = undefined;
        }),
      ),
    );
    if (handledByPi(response)) yield* settleTurn(channel);
    const run: ConversationPromptRun = {
      interrupt: request(channel, { type: "abort" }).pipe(Effect.asVoid),
      requestId: input.requestId,
      settled: untilFatal(channel, Deferred.await(settled)),
      steer: (message) =>
        request(channel, { message, type: "steer" }).pipe(Effect.asVoid),
    };
    return run;
  });

type OpenInput = {
  readonly activation: ExecutorSessionActivationInput;
  readonly dependencies: PiExecutorDependencies;
  readonly executorId: PiExecutorId;
  readonly items?: SessionItemSink;
};

/** The gateway launch a Pi executor needs: a gateway Connection and a model. */
const gatewayOf = Effect.fn("PiExecutor.gateway")(function* ({
  activation,
  dependencies,
  executorId,
}: OpenInput) {
  const connection = yield* dependencies.readConnection(
    activation.executor.connectionId,
  );
  const gateway = yield* resolveGatewayLaunch(
    dependencies.secrets,
    connection,
    activation.executor.model,
  );
  const model = gateway?.model;
  if (gateway === undefined || model === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        `The ${executorId} executor runs on a gateway Connection and a model; create the Session with '--connection <gateway-id> --model <id>'.`,
      ),
    );
  return { gateway, model };
});

/** A launch's optional inputs; the pi executor fails closed without Maia's extension. */
const launchOptions = ({ dependencies, executorId }: OpenInput) => {
  const { piExtension, readDenials } = dependencies;
  return executorId === "pi" && piExtension === undefined
    ? Effect.fail(
        transportFault("The pi executor has no Maia extension to load."),
      )
    : Effect.succeed({
        ...(piExtension === undefined ? {} : { piExtension }),
        ...(readDenials === undefined ? {} : { readDenials }),
      });
};

/** Prepares the Session's private home and launches the approved executable. */
const launch = Effect.fn("PiExecutor.launch")(function* (input: OpenInput) {
  const { activation, dependencies, executorId } = input;
  const options = yield* launchOptions(input);
  const executable = yield* dependencies.resolveExecutable();
  const { gateway, model } = yield* gatewayOf(input);
  const folders = piExecutorFolders(executorId, activation);
  yield* preparePiExecutorHome(
    dependencies.fileSystem,
    folders,
    piGatewayModels(gateway, model),
  );
  const spawned = yield* dependencies.manager.spawn(
    piExecutorLaunchRequest({
      activation,
      base: dependencies.environment,
      executable,
      executorId,
      folders,
      gateway,
      model,
      ...options,
    }),
  );
  if (spawned.control !== "process" || spawned.standardInput === undefined)
    return yield* Effect.fail(
      transportFault("The Pi executor process has no piped input."),
    );
  return { spawned, standardInput: spawned.standardInput };
});

const makeChannel = Effect.fn("PiExecutor.channel")(function* (
  { activation, dependencies, executorId, items }: OpenInput,
  standardInput: ManagedProcessInput,
) {
  const permit = yield* Semaphore.make(1);
  const channel: Channel = {
    activation,
    ...(dependencies.approvals === undefined
      ? {}
      : { approvals: dependencies.approvals }),
    executorId,
    fatal: yield* Deferred.make<never, NodeRuntimeError>(),
    ...(items === undefined ? {} : { items }),
    state: { closing: false, messages: 0, nextId: 0, pending: new Map() },
    write: (record) =>
      standardInput
        .write(encoder.encode(`${JSON.stringify(record)}\n`))
        .pipe(permit.withPermit),
  };
  return channel;
});

/** Fails the conversation when the process ends, closes its input on scope close. */
const supervise = Effect.fn("PiExecutor.supervise")(function* (
  channel: Channel,
  launched: Effect.Success<ReturnType<typeof launch>>,
) {
  const { spawned, standardInput } = launched;
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      channel.state.closing = true;
    }).pipe(Effect.andThen(Effect.ignore(standardInput.close))),
  );
  const ended = (message: string) =>
    failOnEnd(channel, makeProcessExitError(message));
  yield* readOutput(channel, spawned.standardOutput).pipe(
    Effect.andThen(ended("The Pi executor ended its output.")),
    Effect.catch((error) => failOnEnd(channel, error)),
    Effect.forkScoped,
  );
  yield* spawned.exit.pipe(
    Effect.andThen(ended("The Pi executor process exited.")),
    Effect.catch((error) => failOnEnd(channel, error)),
    Effect.forkScoped,
  );
});

const readSessionState = (channel: Channel) =>
  request(channel, { type: "get_state" }).pipe(
    Effect.flatMap(({ data }) =>
      decodeState(data).pipe(
        Effect.mapError(() =>
          frameFault("The Pi executor's state is unreadable."),
        ),
      ),
    ),
  );

/**
 * One Session's conversation with official Pi RPC: Maia launches the
 * approved executable through the process manager, sends each turn as a
 * `prompt`, takes a steer into the running turn, aborts on interrupt, holds
 * each dialog for a person and settles the turn on `agent_settled`.
 */
export const openPiExecutorConversation = Effect.fn("PiExecutor.open")(
  function* (
    input: OpenInput,
  ): Effect.fn.Return<SessionConversation, NodeRuntimeError, Scope.Scope> {
    const launched = yield* launch(input);
    const channel = yield* makeChannel(input, launched.standardInput);
    yield* supervise(channel, launched);
    const state = yield* readSessionState(channel);
    return {
      binding: {
        runtimeSessionId: state.sessionId,
        runtimeThreadId: state.sessionId,
      },
      failure: Deferred.await(channel.fatal),
      prompt: (turn) => promptRun(channel, turn),
    };
  },
);
