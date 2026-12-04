import { nextCompactId } from "@maiaos/client-core/id-generator";
import type { Session } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  confirmSteer,
  type MessageFile,
  previewSteer,
  queueMessage,
} from "../../composer";
import {
  type Connection,
  readNode,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type { SessionCreateFields } from "../../preview-shell/conversation/picker";

import {
  type Start,
  type Started,
  startIn,
  startManager,
  type Target,
} from "..";

/**
 * A write that failed, with the same write again under the same command id:
 * Retry runs `again`, so the Node reconciles it with the first attempt's
 * receipt instead of doing the work twice.
 */
export type Retriable<TValue> = WriteFailure & {
  readonly again: Effect.Effect<TValue, Retriable<TValue>, Connection>;
};

/**
 * Tells `onFailure` of a refusal, with the Node's words. The view that hears
 * it shows it in place, so the frame's notice stays quiet (an empty text)
 * and the person never reads the same refusal twice.
 */
export const tellingFailure = <TValue, TFailure extends WriteFailure>(
  program: Effect.Effect<TValue, TFailure, Connection>,
  onFailure: (failure: TFailure) => void,
): Effect.Effect<TValue, WriteFailure, Connection> =>
  program.pipe(
    Effect.tapError((failure) =>
      Effect.sync(() => {
        onFailure(failure);
      }),
    ),
    Effect.mapError((): WriteFailure => ({ text: "" })),
  );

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

/** How a message reaches a Session whose turn runs: behind the turn (the default), or into it. */
export type SendMode = "queue" | "steer";

/** What the Node did with a message: started or queued a turn, or steered the running one. */
export type Delivery = "queued" | "started" | "steered";

/** The Session's revision now: a retry may follow a change the snapshot has not read yet. */
const revisionNow = (sessionId: string) =>
  readNode((client, options) =>
    client.showSession({ sessionId }, options),
  ).pipe(
    Effect.map(({ session }) => session.revision),
    Effect.mapError((): WriteFailure => ({
      text: "The Node did not say where the Session stands.",
    })),
  );

/** The turn that runs now, if one does (`turn.queue.list`). */
const activeTurnOf = (sessionId: string) =>
  readNode((client, options) =>
    client.listTurnQueue({ sessionId }, options),
  ).pipe(
    Effect.map(({ activeTurn }) => activeTurn),
    Effect.mapError((): WriteFailure => ({
      text: "The Node did not say which turn runs.",
    })),
  );

type Message = {
  readonly attachments: readonly MessageFile[];
  readonly commandId: string;
  readonly revision: string;
  readonly sessionId: string;
  readonly text: string;
};

/**
 * Steers the running turn with the message: `turn.steer.preview`, then its
 * confirmation at once (D-357: a message to a running Session steers or
 * queues with no confirm). No turn runs: the message sends as a new turn.
 */
const steer = (message: Message) =>
  Effect.gen(function* () {
    // A steer carries text alone: files reach the running turn as a `now` send (D-437).
    if (message.attachments.length > 0) return yield* sendNow(message);
    const active = yield* activeTurnOf(message.sessionId);
    if (active === undefined) return yield* queue(message);
    // A steer carries text alone: files reach the running turn as a `now` send (D-437).
    if (message.attachments.length > 0) return yield* sendNow(message);
    const preview = yield* previewSteer(
      { revision: message.revision, text: message.text, turnId: active.id },
      message.commandId,
    );
    yield* confirmSteer(preview);
    return "steered" as const;
  });

const queue = ({ commandId, ...message }: Message) =>
  queueMessage(message, commandId).pipe(
    Effect.map(({ turn }): Delivery =>
      turn.state === "queued" ? "queued" : "started",
    ),
  );

/**
 * A message with files for the running turn: `turn.send` with `delivery:
 * "now"`. The Node takes it into the turn where the executor can, and
 * otherwise interrupts the turn and runs the message next.
 */
const sendNow = ({ commandId, ...message }: Message) =>
  queueMessage({ ...message, delivery: "now" }, commandId).pipe(
    Effect.map(({ turn }): Delivery =>
      turn.state === "queued" ? "queued" : "steered",
    ),
  );

/**
 * Sends a message to a Session under one command id: `turn.send`, which
 * starts a turn or queues behind the running one, or a steer of the running
 * turn. A retry keeps the id and reads the Session's revision again.
 */
export const deliver = (
  session: Pick<Session, "id" | "revision">,
  {
    attachments = [],
    mode,
    text,
  }: {
    readonly attachments?: readonly MessageFile[];
    readonly mode: SendMode;
    readonly text: string;
  },
) =>
  keepingCommand((commandId, retry) =>
    Effect.gen(function* () {
      const revision = retry
        ? yield* revisionNow(session.id)
        : session.revision;
      const message = {
        attachments,
        commandId,
        revision,
        sessionId: session.id,
        text,
      };
      return yield* mode === "steer" ? steer(message) : queue(message);
    }),
  );

/**
 * Removes a message that waits in the queue (`turn.cancel` at the queued
 * turn's revision). `already_dispatched`: the turn left the queue first and
 * runs, and the Node removed nothing.
 */
export const cancelQueued = ({
  revision,
  turnId,
}: {
  readonly revision: string;
  readonly turnId: string;
}) =>
  writeNode((client, { commandId, options }) =>
    client.cancelTurn(
      { commandId, expectedRevision: revision, turnId },
      options,
    ),
  ).pipe(
    Effect.flatMap(({ outcome }) =>
      outcome === "cancelled"
        ? Effect.void
        : Effect.fail<WriteFailure>({
            text: "That message already started, so it was not removed.",
          }),
    ),
  );

type StartedSession = Extract<Started, { readonly sessionId: string }>;

/**
 * One start that stops fails with its words, and Retry resumes the attempt
 * it left: the Node answers the same commands, so a Session the first try
 * created is the one the retry continues, never a second one.
 */
const resuming = (
  start: Start,
  run: (start: Start) => Effect.Effect<Started, never, Connection>,
): Effect.Effect<StartedSession, Retriable<StartedSession>, Connection> =>
  run(start).pipe(
    Effect.flatMap((outcome) =>
      "failed" in outcome
        ? Effect.fail({
            again: resuming(
              outcome.attempt === undefined
                ? start
                : { ...start, resume: outcome.attempt },
              run,
            ),
            text: outcome.failed,
          })
        : Effect.succeed(outcome),
    ),
  );

/** The words for a fan-out where a Session stopped: the count that started, then the first stop's words. */
const stoppedOf = (outcomes: readonly Started[]): string | undefined => {
  const stopped = outcomes.flatMap((outcome) =>
    "failed" in outcome ? [outcome.failed] : [],
  );
  const [first] = stopped;
  if (first === undefined) return undefined;
  const started = outcomes.length - stopped.length;
  return started === 0
    ? first
    : `${String(started)} of ${String(outcomes.length)} Sessions started; ${first}`;
};

/**
 * Starts one first message as one Session per entry, side by side, so one
 * that stops never stops the others. The answer is the first Session that
 * started; any stop fails with `stoppedOf`'s words, and Retry resumes the
 * starts that stopped, each from its own attempt.
 */
export const startEach = (
  starts: readonly Start[],
): Effect.Effect<StartedSession, Retriable<StartedSession>, Connection> =>
  Effect.all(starts.map(startIn), { concurrency: "unbounded" }).pipe(
    Effect.flatMap((outcomes) => {
      const stopped = starts.flatMap((start, index) => {
        const outcome = outcomes[index];
        if (outcome === undefined || !("failed" in outcome)) return [];
        return [
          outcome.attempt === undefined
            ? start
            : { ...start, resume: outcome.attempt },
        ];
      });
      const first = outcomes.find(
        (outcome): outcome is StartedSession => "sessionId" in outcome,
      );
      return stopped.length === 0 && first !== undefined
        ? Effect.succeed(first)
        : Effect.fail({
            again: startEach(stopped),
            text: stoppedOf(outcomes) ?? "No Session to start",
          });
    }),
  );

/** What a message on a target gave: where the Session went for a start, how the Node took it for a Session. */
export type Sent = Delivery | StartedSession;

/**
 * The program a message on a target runs: a turn of a Session (queued or
 * steered by `mode`), or a start with the picker's `session.create` fields,
 * one Session per entry of `starts` (a fan-out). The manager is one Session.
 */
export const messageTo = (
  target: Target,
  text: string,
  options: {
    /** Files for a turn of a Session; a start carries none. */
    readonly attachments?: readonly MessageFile[];
    readonly mode: SendMode;
    readonly starts: readonly SessionCreateFields[];
  },
): Effect.Effect<Sent, Retriable<Sent>, Connection> => {
  const { starts } = options;
  const turn = { ...options, text };
  const startOf =
    (projectId: string) =>
    (fields: SessionCreateFields): Start => ({ ...fields, projectId, text });
  switch (target.kind) {
    case "session":
      return deliver(target.entry.session, turn);
    case "new": {
      const each = starts.map(startOf(target.projectId));
      return each.length === 1 && each[0] !== undefined
        ? resuming(each[0], startIn)
        : startEach(each);
    }
    case "manager":
      return target.manager === undefined
        ? resuming(startOf(target.projectId)(starts[0] ?? {}), startManager)
        : deliver(target.manager.session, turn);
  }
};
