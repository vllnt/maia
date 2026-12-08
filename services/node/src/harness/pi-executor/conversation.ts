import type { Connection, SessionItem } from "@maiaos/protocol";
import {
  Deferred,
  Effect,
  type FileSystem,
  Schema,
  type Scope,
  Semaphore,
  Stream,
} from "effect";

import {
  makeNodeRuntimeError,
  makeProcessExitError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ManagedProcessInput,
  ProcessResourceManagerService,
} from "../../runtime/process/resource/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";
import type { SessionItemSink } from "../../session/stream/index.js";
import {
  type ConversationPromptRun,
  type ConversationSettlement,
  declineFeedbackMessage,
  type ExecutorSessionActivationInput,
  type SessionConversation,
  type WorkerApprovalOutcome,
  type WorkerApprovals,
} from "../conversation/index.js";
import { resolveGatewayLaunch } from "../gateway/index.js";
import { StrictLfJsonlDecoder } from "../pi-rpc/index.js";

import {
  PI_EXECUTOR_CHUNK_BYTES,
  type PiExecutable,
  piExecutorFolders,
  type PiExecutorId,
  piExecutorLaunchRequest,
  piGatewayModels,
  preparePiExecutorHome,
} from "./launch.js";
import {
  contentText,
  DIALOG_METHODS,
  type PiRecord,
  type PiResponse,
  type PiUiRequest,
  readPiRecord,
} from "./records.js";

/** What the Node gives a Pi executor adapter. */
export type PiExecutorDependencies = {
  /** Where the agent's questions wait for a person; without it, Maia cancels them. */
  readonly approvals?: WorkerApprovals;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly manager: ProcessResourceManagerService;
  /** The Pi extension file `pi` loads; a `pi` launch without it fails closed. */
  readonly piExtension?: string;
  readonly readConnection: (
    connectionId: string,
  ) => Effect.Effect<Connection, NodeRuntimeError>;
  /** Paths the agent's tree must not read: the runtime directory and the auth file. */
  readonly readDenials?: readonly string[];
  /** The executable a person approved through `maia integration apply`. */
  readonly resolveExecutable: () => Effect.Effect<
    PiExecutable,
    NodeRuntimeError
  >;
  /** Where a launch finds the gateway Connection's key. */
  readonly secrets?: SecretStoreService;
};

/** Pi prints whole messages on one line; a record holds at most this. */
const MAX_RECORD_BYTES = 8 * 1024 * 1024;
const MAX_RECORDS_PER_CHUNK = 4096;

const encoder = new TextEncoder();

const transportFault = (message: string) =>
  makeNodeRuntimeError("transport_failed", message);
const frameFault = (message: string) =>
  makeNodeRuntimeError("frame_invalid", message);

type Turn = {
  readonly settled: Deferred.Deferred<ConversationSettlement, NodeRuntimeError>;
  text: string;
  readonly turnId: string;
};

type State = {
  closing: boolean;
  messages: number;
  nextId: number;
  readonly pending: Map<
    string,
    Deferred.Deferred<PiResponse, NodeRuntimeError>
  >;
  turn?: Turn;
};

type Channel = {
  readonly activation: ExecutorSessionActivationInput;
  readonly approvals?: WorkerApprovals;
  readonly executorId: PiExecutorId;
  readonly fatal: Deferred.Deferred<never, NodeRuntimeError>;
  readonly items?: SessionItemSink;
  readonly state: State;
  readonly write: (record: object) => Effect.Effect<void, NodeRuntimeError>;
};

const untilFatal = <TValue>(
  channel: Channel,
  effect: Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.raceFirst(effect, Deferred.await(channel.fatal));

/** Sends one command and waits for Pi's response to it; a refusal fails naming the command. */
const request = (
  channel: Channel,
  command: Readonly<Record<string, unknown>>,
) =>
  Effect.gen(function* () {
    channel.state.nextId += 1;
    const id = `maia-${String(channel.state.nextId)}`;
    const answered = yield* Deferred.make<PiResponse, NodeRuntimeError>();
    channel.state.pending.set(id, answered);
    yield* channel.write({ ...command, id });
    const response = yield* untilFatal(channel, Deferred.await(answered));
    return response.success
      ? response
      : yield* Effect.fail(
          frameFault(
            `Pi refused '${response.command}': ${response.error ?? "no reason given"}.`,
          ),
        );
  });

const toolItem = (
  name: string,
  output?: readonly { readonly text?: string; readonly type: string }[],
): SessionItem => {
  const text = output === undefined ? "" : contentText(output);
  return {
    kind: "tool_call",
    name,
    ...(text === "" ? {} : { output: text }),
  };
};

const reportMessage = (channel: Channel, text: string) => {
  if (channel.state.turn !== undefined) channel.state.turn.text = text;
  if (channel.items === undefined || text === "") return;
  channel.state.messages += 1;
  const key = `message-${String(channel.state.messages)}`;
  const item: SessionItem = { kind: "message", role: "assistant", text };
  channel.items.itemStarted({ item, key });
  channel.items.itemCompleted({ item, key, status: "completed" });
};

/** What Pi's dialog reads back for a person's decision. */
const uiResponse = (
  ui: PiUiRequest,
  outcome: WorkerApprovalOutcome,
): Readonly<Record<string, unknown>> => {
  const base = { id: ui.id, type: "extension_ui_response" };
  if (outcome.decision === "deny") return { ...base, cancelled: true };
  if (ui.method === "confirm") return { ...base, confirmed: true };
  return {
    ...base,
    value: outcome.decision === "answer" ? outcome.answer : "yes",
  };
};

/**
 * Pi's dialog reply carries no text, so a decline's feedback reaches the
 * running turn as a steer. A steer Pi refuses leaves the decline unchanged.
 */
const steerFeedback = (channel: Channel, outcome: WorkerApprovalOutcome) => {
  const message = declineFeedbackMessage(outcome);
  return message === undefined
    ? Effect.void
    : request(channel, { message, type: "steer" }).pipe(Effect.ignore);
};

/** Holds one of Pi's dialogs for a person and answers it with their decision. */
const answerDialog = (channel: Channel, ui: PiUiRequest) =>
  Effect.gen(function* () {
    const turnId = channel.state.turn?.turnId;
    const outcome: WorkerApprovalOutcome =
      channel.approvals === undefined || turnId === undefined
        ? { decision: "deny", reason: "No person can answer here." }
        : yield* channel.approvals.ask(
            {
              executor: channel.executorId,
              forSessionOffered: false,
              kind: "question",
              reason: "The agent needs a decision.",
              sessionId: channel.activation.sessionId,
              summary: ui.title ?? ui.message ?? "The agent asks a question.",
              turnId,
              workspaceId: channel.activation.workspaceId,
            },
            channel.items,
          );
    yield* channel.write(uiResponse(ui, outcome));
    yield* steerFeedback(channel, outcome);
  });

const settleTurn = (channel: Channel) => {
  const turn = channel.state.turn;
  if (turn === undefined) return Effect.void;
  channel.state.turn = undefined;
  return Deferred.succeed(turn.settled, { responseText: turn.text }).pipe(
    Effect.asVoid,
  );
};

/** A dialog waits for a person on its own fiber, so Pi's output keeps flowing. */
const onDialog = (channel: Channel, ui: PiUiRequest) =>
  DIALOG_METHODS.has(ui.method)
    ? answerDialog(channel, ui).pipe(
        Effect.catch((error) => Deferred.fail(channel.fatal, error)),
        Effect.forkScoped,
        Effect.asVoid,
      )
    : Effect.void;

const onResponse = (channel: Channel, response: PiResponse) =>
  Effect.suspend(() => {
    const { id } = response;
    const waiting =
      id === undefined ? undefined : channel.state.pending.get(id);
    if (waiting === undefined || id === undefined) return Effect.void;
    channel.state.pending.delete(id);
    return Deferred.succeed(waiting, response).pipe(Effect.asVoid);
  });

type ToolEnd = Extract<PiRecord, { readonly type: "tool_execution_end" }>;

const onToolEnd = (channel: Channel, record: ToolEnd) =>
  Effect.sync(() => {
    channel.items?.itemCompleted({
      item: toolItem(record.toolName, record.result?.content),
      key: record.toolCallId,
      status: record.isError === true ? "failed" : "completed",
    });
  });

/** Acts on one record Pi printed. */
const handleRecord = (
  channel: Channel,
  record: PiRecord,
): Effect.Effect<void, never, Scope.Scope> => {
  switch (record.type) {
    case "agent_settled":
      return settleTurn(channel);
    case "extension_ui_request":
      return onDialog(channel, record);
    case "message_end":
      return Effect.sync(() => {
        if (record.message.role === "assistant")
          reportMessage(channel, contentText(record.message.content));
      });
    case "response":
      return onResponse(channel, record);
    case "tool_execution_end":
      return onToolEnd(channel, record);
    case "tool_execution_start":
      return Effect.sync(() => {
        channel.items?.itemStarted({
          item: toolItem(record.toolName),
          key: record.toolCallId,
        });
      });
  }
};

const handleValue = (channel: Channel, value: unknown) => {
  const record = readPiRecord(value);
  if (record === "invalid")
    return Effect.fail(
      frameFault("The Pi executor printed a record Maia cannot read."),
    );
  return record === undefined ? Effect.void : handleRecord(channel, record);
};

/** Reads Pi's stdout to its end; anything it cannot read fails the conversation. */
const readOutput = (
  channel: Channel,
  output: Stream.Stream<Uint8Array, NodeRuntimeError>,
) => {
  const decoder = new StrictLfJsonlDecoder(
    MAX_RECORD_BYTES,
    MAX_RECORDS_PER_CHUNK,
  );
  return output.pipe(
    Stream.runForEach((chunk) =>
      Effect.try({
        catch: () => frameFault("The Pi executor printed an invalid record."),
        try: () => decoder.accept(chunk),
      }).pipe(
        Effect.flatMap((values) =>
          Effect.forEach(values, (value) => handleValue(channel, value), {
            discard: true,
          }),
        ),
      ),
    ),
  );
};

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

/**
 * Writes one record in order, in chunks no larger than the process host takes
 * at once: it refuses a larger chunk as `frame_invalid`, and a fork's first
 * prompt carries a handoff of up to 16 KiB before its JSON and turn context.
 */
export const writePiRecord = (
  input: Pick<ManagedProcessInput, "write">,
  record: object,
) => {
  const bytes = encoder.encode(`${JSON.stringify(record)}\n`);
  return Effect.forEach(
    Array.from(
      { length: Math.ceil(bytes.byteLength / PI_EXECUTOR_CHUNK_BYTES) },
      (_, index) =>
        bytes.subarray(
          index * PI_EXECUTOR_CHUNK_BYTES,
          (index + 1) * PI_EXECUTOR_CHUNK_BYTES,
        ),
    ),
    (chunk) => input.write(chunk),
    { discard: true },
  );
};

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
      writePiRecord(standardInput, record).pipe(permit.withPermit),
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
