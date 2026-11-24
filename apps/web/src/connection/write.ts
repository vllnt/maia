import { nextCompactId } from "@maiaos/client-core/id-generator";
import {
  classifyClientError,
  type LocalNodeClient,
  MaiaClientError,
  type MaiaErrorKind,
} from "@maiaos/sdk";
import { Effect } from "effect";

import { Connection } from "./connection";

/** What one request of a command carries to the SDK call: the command's identity and the request options. */
export type WriteCall = {
  /** The command's ID: put it in the parameters that take one. */
  readonly commandId: string;
  readonly options: {
    readonly messageId: string;
    readonly signal: AbortSignal;
  };
};

/** Why a command did not complete, as the sentence a person reads. */
export type WriteFailure = { readonly text: string };

/** How long a request waits for the Node before the page calls it unanswered. */
const DEADLINE = "30 seconds";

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
 * one, else the page's words for the kind of failure.
 */
export const failureText = (error: unknown): string => {
  if (error instanceof MaiaClientError && error.remoteError !== undefined)
    return error.remoteError.message;
  return KIND_TEXT[classifyClientError(error, { mutation: true }).kind];
};

const unanswered: WriteFailure = { text: KIND_TEXT.outcome_unknown };

/**
 * One command to the Node through the page's connection: a command ID and a
 * request ID, a deadline, and an abort on interruption of the program. It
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
    const { client } = yield* Connection;
    const command = commandId ?? (yield* nextCompactId("command"));
    const messageId = yield* nextCompactId("panel");
    return yield* Effect.tryPromise({
      catch: (error): WriteFailure => ({ text: failureText(error) }),
      try: (signal) =>
        request(client, { commandId: command, options: { messageId, signal } }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: DEADLINE,
        orElse: () => Effect.fail(unanswered),
      }),
    );
  });
