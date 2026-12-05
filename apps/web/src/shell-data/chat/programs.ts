import { nextCompactId } from "@maiaos/client-core/id-generator";
import { MaiaClientError } from "@maiaos/sdk";
import {
  handOffToSuccessor,
  type Successor,
  successorClientOf,
  SuccessorNotRunning,
} from "@maiaos/sdk/browser/effect";
import { Effect } from "effect";
import { constUndefined, identity } from "effect/Function";

import {
  Connection,
  readNode,
  type WriteFailure,
  writeFailureOf,
  writeNode,
} from "../../connection";
import type { ForkPoint, SwitchTarget } from "../../preview-shell";
import type { PlacementRefusal } from "../../preview-shell/chat-tools";
import { readPlacement } from "../machines";
import { codingOf, type ReadingSessions } from "../review";

import {
  changedPathsOf,
  type ForkPreview,
  placementRefusalOf,
  type SwitchPreview,
} from "./map";

const NO_FILES: readonly string[] = [];

/**
 * The paths each Session changed (`session.diff` with counts and no patch), read
 * side by side. A Session without a worktree links no file and never asks for a
 * diff (`reading` remembers which have one); a read the Node refuses links no
 * file either.
 */
export const readChangedFiles = (
  sessionIds: readonly string[],
  reading: ReadingSessions,
) =>
  Effect.forEach(
    sessionIds,
    (sessionId) =>
      codingOf(sessionId, reading).pipe(
        Effect.flatMap((coding) =>
          coding
            ? readNode((client, options) =>
                client.diffSession({ sessionId, stat: true }, options),
              ).pipe(Effect.map(changedPathsOf))
            : Effect.succeed(NO_FILES),
        ),
        Effect.orElseSucceed(() => NO_FILES),
        Effect.map((paths) => [sessionId, paths] as const),
      ),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((entries) => new Map(entries)));

/**
 * What a new Session of each executor would meet on this Node
 * (`session.placement.show`, side by side), by executor: the refusals
 * alone. A read that fails blocks nothing, so the page never holds a send
 * on a missing answer.
 */
export const readPlacementRefusals = (executors: readonly string[]) =>
  Effect.forEach(
    executors,
    (executor) =>
      readPlacement(executor).pipe(
        Effect.map(placementRefusalOf),
        Effect.orElseSucceed(constUndefined),
        Effect.map((refusal) => [executor, refusal] as const),
      ),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(
      (entries): ReadonlyMap<string, PlacementRefusal> =>
        new Map(
          entries.flatMap(([executor, refusal]) =>
            refusal === undefined ? [] : [[executor, refusal] as const],
          ),
        ),
    ),
  );

/** Asks the Node what forking a Session at `point`, or at its newest turn, would do (`session.fork.preview`). Nothing changes yet. */
export const previewFork = (sessionId: string, point?: ForkPoint) =>
  writeNode((client, { commandId, options }) =>
    client.call(
      "session.fork.preview",
      { commandId, sessionId, ...point },
      options,
    ),
  );

/** How long one request of a handoff waits for the Node, as `writeNode` waits. */
const DEADLINE = "30 seconds";

type Request<TParameters, TResult> = (
  parameters: TParameters,
  options: { readonly messageId: string; readonly signal: AbortSignal },
) => Promise<TResult>;

/** One request of the page's client as an Effect: interruption aborts it, and no answer in time fails it as unanswered. */
const lifted =
  <TParameters, TResult>(request: Request<TParameters, TResult>) =>
  (parameters: TParameters, { messageId }: { readonly messageId: string }) =>
    Effect.tryPromise({
      catch: identity,
      try: (signal) => request(parameters, { messageId, signal }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: DEADLINE,
        orElse: () =>
          Effect.fail(
            new MaiaClientError(
              "deadline_exceeded",
              "The Node did not answer before the deadline.",
            ),
          ),
      }),
    );

const handOffFailureOf = (error: unknown): WriteFailure =>
  error instanceof SuccessorNotRunning
    ? {
        text: `The new Session ${error.session.id} is ${error.session.state}, so it did not take the conversation; it stays in the Session list.`,
      }
    : writeFailureOf(error);

/**
 * Starts the Session a confirmed fork or switch created and, for a rerun,
 * sends it the handoff as its first turn: the SDK's `handOffToSuccessor`, the
 * flow the CLI runs. Any other successor waits idle for its first message.
 * The confirmation's command id derives the IDs of both steps, so a retry
 * starts and sends nothing twice.
 */
const handedOff =
  (commandId: string) =>
  <TConfirmed extends Successor>(confirmed: TConfirmed) =>
    Effect.gen(function* () {
      const { client, forgetReads } = yield* Connection;
      const successor = successorClientOf(
        {
          getReceipt: lifted((parameters, options) =>
            client.getReceipt(parameters, options),
          ),
          sendTurn: lifted((parameters, options) =>
            client.sendTurn(parameters, options),
          ),
          showSession: lifted((parameters, options) =>
            client.showSession(parameters, options),
          ),
          startSession: lifted((parameters, options) =>
            client.startSession(parameters, options),
          ),
        },
        (prefix) => nextCompactId(prefix === "request" ? "panel" : prefix),
      );
      yield* handOffToSuccessor(successor, commandId, confirmed).pipe(
        Effect.mapError(handOffFailureOf),
        Effect.ensuring(forgetReads),
      );
      return confirmed;
    });

/**
 * Confirms a previewed fork (`session.fork.confirm`): it repeats what the
 * preview bound, under the preview's own command id, so a retry reconciles
 * with the first attempt's receipt instead of forking twice. The new
 * Session then starts, and a rerun sends its handoff.
 */
export const confirmFork = (preview: ForkPreview) =>
  writeNode(
    (client, { commandId, options }) =>
      client.call(
        "session.fork.confirm",
        {
          ...(preview.checkpoint === undefined
            ? {}
            : { checkpoint: preview.checkpoint }),
          commandId,
          expectedRevision: preview.expectedRevision,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
          ...(preview.rerun === undefined ? {} : { rerun: preview.rerun }),
          sessionId: preview.sessionId,
          turnId: preview.turnId,
          validUntil: preview.validUntil,
        },
        options,
      ),
    preview.commandId,
  ).pipe(Effect.flatMap(handedOff(preview.commandId)));

/** Asks the Node what moving a Session to another executor or model would do (`session.switch.preview`). Nothing changes yet. */
export const previewSwitch = (sessionId: string, target: SwitchTarget) =>
  writeNode((client, { commandId, options }) =>
    client.call(
      "session.switch.preview",
      { commandId, sessionId, target },
      options,
    ),
  );

/**
 * Confirms a previewed switch (`session.switch.confirm`) under the preview's
 * own command id, as a fork does: a retry reconciles with the first
 * attempt's receipt instead of starting a second Session. The new Session
 * then starts and waits idle for its first message.
 */
export const confirmSwitch = (preview: SwitchPreview) =>
  writeNode(
    (client, { commandId, options }) =>
      client.call(
        "session.switch.confirm",
        {
          commandId,
          expectedRevision: preview.expectedRevision,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
          sessionId: preview.sessionId,
          target: preview.target,
          validUntil: preview.validUntil,
        },
        options,
      ),
    preview.commandId,
  ).pipe(Effect.flatMap(handedOff(preview.commandId)));
