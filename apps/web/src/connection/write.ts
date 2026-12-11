import { nextCompactId } from "@maiaos/client-core/id-generator";
import {
  classifyClientError,
  type LocalNodeClient,
  MaiaClientError,
  type MaiaErrorKind,
} from "@maiaos/sdk";
import { Effect } from "effect";

import { Connection } from "./connection";
import { type NoRoom, noRoomOf, noRoomText } from "./room";

/** What one request of a command carries to the SDK call: the command's identity and the request options. */
export type WriteCall = {
  /** The command's ID: put it in the parameters that take one. */
  readonly commandId: string;
  readonly options: {
    readonly messageId: string;
    readonly signal: AbortSignal;
  };
};

/**
 * Why a command did not complete, as the sentence a person reads.
 * `unanswered` marks a command the Node never answered (offline, or past
 * the deadline): it may have landed, so a page never calls it "not sent".
 */
export type WriteFailure = {
  /** The Node's protocol code (or the SDK's), when one applies, so a page can say it in plainer words. */
  readonly code?: string;
  /** The Node's own words, folded under `text` when a page says it plainer. */
  readonly detail?: string;
  /** The Node had no room for it (`room.ts`): `text` names it plainly, then gives the Node's figures, and the page may offer Try again. */
  readonly room?: NoRoom;
  readonly text: string;
  readonly unanswered?: true;
};

/** How long a write waits for the Node when its connection names no deadline: a browser page, where no sheet holds it. */
export const BROWSER_WRITE_DEADLINE_MILLISECONDS = 30_000;

/** What a page tells a person when the Node gave no text of its own, by kind of failure. */
const KIND_TEXT: Readonly<Record<MaiaErrorKind, string>> = {
  cancelled: "The request was cancelled.",
  conflict: "The Session changed. Read it again, then try again.",
  declined: "The request was declined.",
  denied: "The Node does not let this session do that.",
  invalid: "The Node could not take that input.",
  ["not_found"]: "The Node does not hold that Session.",
  offline: "The Node did not answer. Check that it is running.",
  ["outcome_unknown"]:
    "The Node did not answer, so the change may have been made. Read the current state again.",
  refused: "The Node refused the request.",
  unavailable: "This Node does not offer that operation.",
};

/**
 * The words for a failed command: the Node's own text when it answered with
 * one (after the plain words for a refusal for lack of room, `room.ts`),
 * else the page's words for the kind of failure.
 */
export const failureText = (error: unknown): string => {
  if (error instanceof MaiaClientError && error.remoteError !== undefined) {
    const room = noRoomOf(error.remoteError);
    const { message } = error.remoteError;
    return room === undefined ? message : `${noRoomText(room)} ${message}`;
  }
  return KIND_TEXT[classifyClientError(error, { mutation: true }).kind];
};

const unanswered: WriteFailure = {
  text: KIND_TEXT.outcome_unknown,
  unanswered: true,
};

/**
 * A refusal for lack of room: the plain words, then the Node's sentence,
 * in `text` (every page shows it), and the room it lacked, so a page can
 * offer Try again. None for any other error.
 */
const roomFailureOf = (error: unknown): undefined | WriteFailure => {
  if (!(error instanceof MaiaClientError) || error.remoteError === undefined)
    return undefined;
  const room = noRoomOf(error.remoteError);
  return room === undefined
    ? undefined
    : { code: error.remoteError.code, room, text: failureText(error) };
};

/** A failed command as the page shows it: its words, and whether the Node never answered. */
export const writeFailureOf = (error: unknown): WriteFailure => {
  const full = roomFailureOf(error);
  if (full !== undefined) return full;
  const text = failureText(error);
  const { code, kind } = classifyClientError(error, { mutation: true });
  const coded = code === undefined ? {} : { code };
  return kind === "offline" || kind === "outcome_unknown"
    ? { ...coded, text, unanswered: true }
    : { ...coded, text };
};

/**
 * One command to the Node through the page's connection: a command ID and a
 * request ID, the connection's write deadline, and an abort on interruption of the program. It
 * sends once and never retries; a failure carries the sentence to show.
 * Pass the SDK call and hand `call.options` on:
 * `writeNode((client, call) => client.stopSession({ commandId: call.commandId, ... }, call.options))`.
 * A confirmation names the command its preview opened: pass that ID as
 * `commandId`, and the Node answers both steps as one command.
 */
export const writeNode = <TResult>(
  request: (client: LocalNodeClient, call: WriteCall) => Promise<TResult>,
  commandId?: string,
): Effect.Effect<TResult, WriteFailure, Connection> =>
  Effect.gen(function* () {
    const {
      client,
      forgetReads,
      writeDeadlineMillis = BROWSER_WRITE_DEADLINE_MILLISECONDS,
    } = yield* Connection;
    const command = commandId ?? (yield* nextCompactId("command"));
    const messageId = yield* nextCompactId("panel");
    return yield* Effect.tryPromise({
      catch: writeFailureOf,
      try: (signal) =>
        request(client, { commandId: command, options: { messageId, signal } }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: writeDeadlineMillis,
        orElse: () => Effect.fail(unanswered),
      }),
      // Whatever the end (an answer, a refusal, no answer in time), the write
      // may have changed what the page read before.
      Effect.ensuring(forgetReads),
    );
  });

/**
 * A write that failed, with the same write again under the same command id:
 * Retry runs `again`, so the Node reconciles it with the first attempt's
 * receipt instead of doing the work twice.
 */
export type Retriable<TValue> = WriteFailure & {
  readonly again: Effect.Effect<TValue, Retriable<TValue>, Connection>;
};

/**
 * Runs `attempt` under one command id minted here. A failure carries the
 * same attempt again, under that id, with `retry` set.
 */
export const keepingCommand = <TValue>(
  attempt: (
    commandId: string,
    retry: boolean,
  ) => Effect.Effect<TValue, WriteFailure, Connection>,
): Effect.Effect<TValue, Retriable<TValue>, Connection> =>
  Effect.flatMap(nextCompactId("command"), (commandId) => {
    const run = (
      retry: boolean,
    ): Effect.Effect<TValue, Retriable<TValue>, Connection> =>
      Effect.suspend(() => attempt(commandId, retry)).pipe(
        Effect.mapError((failure) => ({ ...failure, again: run(true) })),
      );
    return run(false);
  });
