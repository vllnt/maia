import type { SessionItem } from "@maiaos/protocol";
import { Deferred, Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { AcpEntry } from "../../acp-entry/index.js";
import type {
  ConversationPromptRun,
  ConversationSettlement,
} from "../../conversation/index.js";

import { type Channel, type Turn, untilFatal } from "./state.js";

const reportMessage = (channel: Channel, text: string) => {
  const { items, state } = channel;
  if (items === undefined || text === "") return;
  state.messages += 1;
  const key = `message-${String(state.messages)}`;
  const item: SessionItem = { kind: "message", role: "assistant", text };
  items.itemStarted({ item, key });
  items.itemCompleted({ item, key, status: "completed" });
};

/** Names the step that signs the CLI in, for a refusal the CLI gave for lack of a sign-in. */
export const signInError = (entry: AcpEntry) => (error: NodeRuntimeError) =>
  error.code === "authentication_failed"
    ? makeNodeRuntimeError(
        "authentication_failed",
        `The ${entry.label} CLI is not signed in on this node: ${entry.signInStep}.`,
      )
    : error;

const endTurn = (
  channel: Channel,
  turn: Turn,
  result: { readonly error: NodeRuntimeError } | { readonly text: string },
) =>
  Effect.suspend(() => {
    if (Deferred.isDoneUnsafe(turn.settled)) return Effect.void;
    if (channel.state.turn === turn) channel.state.turn = undefined;
    channel.state.titles.clear();
    if ("error" in result)
      return Deferred.fail(turn.settled, result.error).pipe(Effect.asVoid);
    reportMessage(channel, result.text);
    const { model } = channel.state;
    return Deferred.succeed(turn.settled, {
      ...(model === undefined ? {} : { model }),
      responseText: result.text,
    }).pipe(Effect.asVoid);
  });

const beginTurn = (channel: Channel, turnId: string) =>
  Effect.gen(function* () {
    const { prompting, turn: running } = channel.state;
    if (running !== undefined || prompting !== undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "already_running",
          running === undefined
            ? `The ${channel.entry.id} executor's previous turn has not returned yet; stopping the Session clears it.`
            : `The ${channel.entry.id} executor is already running a turn.`,
        ),
      );
    const turn: Turn = {
      cancelled: yield* Deferred.make<true>(),
      settled: yield* Deferred.make<ConversationSettlement, NodeRuntimeError>(),
      text: "",
      textBytes: 0,
      turnId,
    };
    channel.state.turn = turn;
    channel.state.prompting = turn;
    return turn;
  });

const stopReasonError = (entry: AcpEntry, stopReason: string) =>
  makeNodeRuntimeError(
    "transport_failed",
    stopReason === "cancelled"
      ? `The ${entry.label} CLI cancelled the turn.`
      : `The ${entry.label} CLI stopped the turn (${stopReason}).`,
  );

const failPrompt = (channel: Channel, turn: Turn, error: NodeRuntimeError) =>
  (error.code === "authentication_failed"
    ? channel.signedIn(false)
    : Effect.void
  ).pipe(
    Effect.andThen(
      endTurn(channel, turn, { error: signInError(channel.entry)(error) }),
    ),
  );

const runPrompt = (channel: Channel, turn: Turn, message: string) =>
  channel.peer
    .request("session/prompt", {
      prompt: [{ text: message, type: "text" }],
      sessionId: channel.sessionId,
    })
    .pipe(
      Effect.matchEffect({
        onFailure: (error) => failPrompt(channel, turn, error),
        onSuccess: ({ stopReason }) =>
          endTurn(
            channel,
            turn,
            stopReason === "end_turn"
              ? { text: turn.text }
              : { error: stopReasonError(channel.entry, stopReason) },
          ),
      }),
      Effect.ensuring(
        Effect.sync(() => {
          if (channel.state.prompting === turn)
            channel.state.prompting = undefined;
        }),
      ),
    );

/** A steer through the entry's extension; none for an entry without one. */
const steerOf = ({ entry, peer, sessionId }: Channel) => {
  const { steer } = entry;
  return steer === undefined
    ? {}
    : {
        steer: (text: string) =>
          peer
            .requestExtension(steer.method, { sessionId, text })
            .pipe(Effect.asVoid),
      };
};

/**
 * After an interrupt the agent has the stop window to end its turn, which
 * then settles as the agent ended it. Without that, the turn fails with its
 * outcome unknown.
 */
const awaitStop = (channel: Channel, turn: Turn) =>
  Deferred.await(turn.settled).pipe(
    Effect.ignore,
    Effect.timeoutOption(channel.stopWindow),
    Effect.flatMap((ended) =>
      ended._tag === "Some"
        ? Effect.void
        : endTurn(channel, turn, {
            error: makeNodeRuntimeError(
              "deadline_exceeded",
              `The ${channel.entry.label} CLI did not confirm it stopped the turn.`,
            ),
          }),
    ),
  );

/** One turn: the prompt runs on its own fiber; an interrupt sends `session/cancel`. */
export const promptRun = (
  channel: Channel,
  input: {
    readonly message: string;
    readonly requestId: string;
    readonly turnId: string;
  },
) =>
  Effect.gen(function* () {
    const turn = yield* beginTurn(channel, input.turnId);
    yield* channel.fork(runPrompt(channel, turn, input.message));
    const run: ConversationPromptRun = {
      interrupt: Deferred.succeed(turn.cancelled, true).pipe(
        Effect.andThen(channel.fork(awaitStop(channel, turn))),
        Effect.andThen(channel.peer.notifyCancel(channel.sessionId)),
      ),
      requestId: input.requestId,
      settled: untilFatal(channel.fatal, Deferred.await(turn.settled)),
      ...steerOf(channel),
    };
    return run;
  });
