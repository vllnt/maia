import type { Connection, SessionItem } from "@maiaos/protocol";
import { Deferred, Effect, type FileSystem, type Scope, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";
import type { SessionItemSink } from "../../session/stream/index.js";
import {
  type ConversationSettlement,
  declineFeedbackMessage,
  type ExecutorSessionActivationInput,
  type WorkerApprovalOutcome,
  type WorkerApprovals,
} from "../conversation/index.js";
import { StrictLfJsonlDecoder } from "../pi-rpc/index.js";

import type { PiExecutable, PiExecutorId } from "./launch.js";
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

export const encoder = new TextEncoder();

export const transportFault = (message: string) =>
  makeNodeRuntimeError("transport_failed", message);

export const frameFault = (message: string) =>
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

export type Channel = {
  readonly activation: ExecutorSessionActivationInput;
  readonly approvals?: WorkerApprovals;
  readonly executorId: PiExecutorId;
  readonly fatal: Deferred.Deferred<never, NodeRuntimeError>;
  readonly items?: SessionItemSink;
  readonly state: State;
  readonly write: (record: object) => Effect.Effect<void, NodeRuntimeError>;
};

export const untilFatal = <TValue>(
  channel: Channel,
  effect: Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.raceFirst(effect, Deferred.await(channel.fatal));

/** Sends one command and waits for Pi's response to it; a refusal fails naming the command. */
export const request = (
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

export const settleTurn = (channel: Channel) => {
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
export const readOutput = (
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
