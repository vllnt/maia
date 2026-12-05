import type { Approval } from "@maiaos/protocol";
import { Effect } from "effect";

import type { ApprovalService } from "../../approval/index.js";
import { nodeAutomationActorId } from "../../node-automation/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { ObservationCommitSignal } from "../../storage/journal/index.js";
import {
  sendTurnRequest,
  type TurnRequestServices,
  wakeSessionQueue,
} from "../turn/application/index.js";

/** The turn services, the Session's queue, and the answers the approvals hold. */
export type KeptAnswerServices = TurnRequestServices & {
  readonly database: TurnRequestServices["database"] & {
    readonly approvals: Pick<
      ApprovalService,
      "heldAnswers" | "nextHeld" | "nextKeptSettled" | "releaseHeld"
    >;
    readonly readTurnQueue: (sessionId: string) => Effect.Effect<
      {
        readonly activeTurn?: unknown;
        readonly queue: readonly unknown[];
      },
      NodeRuntimeError
    >;
  };
};

/** One command per request, so a second pass finds the turn the first one queued. */
export const keptAnswerCommandId = (approvalId: string): string =>
  `kept-answer.${approvalId}`;

/**
 * The turn that carries the answer to a question the agent did not ask
 * again: the Node's words, the request's id and the accepted answer, nothing
 * else.
 */
export const keptAnswerText = ({ approvalId, resolution }: Approval): string =>
  [
    "[Maia kept answer]",
    "",
    "Before the Maia Node restarted, you asked a question that was still open, and you did not ask it again after the restart. It has been answered.",
    `Request: ${approvalId}`,
    `Answer: ${resolution?.answer ?? ""}`,
  ].join("\n");

/**
 * Queues the answer on its Session once no turn runs or waits there: a worker
 * that runs, or one a waiting turn such as the resume note starts, may still
 * ask again and take the answer itself. A Session that is not running takes it
 * later. It queues as any message does, never `now`, which may interrupt and
 * which a host-authority Session takes from a person alone.
 */
const deliver = Effect.fn("KeptAnswer.deliver")(function* (
  services: KeptAnswerServices,
  approval: Approval,
) {
  const { session } = yield* services.database.showSession(approval.sessionId);
  if (session.state !== "running") return;
  const queue = yield* services.database.readTurnQueue(approval.sessionId);
  if (queue.activeTurn !== undefined || queue.queue.length > 0) return;
  yield* sendTurnRequest(
    services,
    {
      method: "turn.send",
      parameters: {
        commandId: keptAnswerCommandId(approval.approvalId),
        expectedRevision: session.revision,
        input: { text: keptAnswerText(approval), type: "text" },
        sessionId: approval.sessionId,
      },
    },
    nodeAutomationActorId("kept-answer", approval.approvalId),
  );
  yield* services.database.approvals.releaseHeld(approval.approvalId);
});

/**
 * A refused hand-over keeps the answer for a later pass: a hold may lift, a
 * limit may reset. It warns once per answer, not at every pass.
 */
const deliverOne = (
  services: KeptAnswerServices,
  warned: Set<string>,
  approval: Approval,
) =>
  deliver(services, approval).pipe(
    Effect.catch((error: NodeRuntimeError) =>
      warned.has(approval.approvalId)
        ? Effect.void
        : Effect.logWarning(
            "maia.node.kept_answer_refused",
            new Map<string, unknown>([
              ["approvalId", approval.approvalId],
              ["code", error.code],
            ]),
          ).pipe(
            Effect.tap(() =>
              Effect.sync(() => warned.add(approval.approvalId)),
            ),
          ),
    ),
  );

/** One pass: hands each held answer whose Session can take it now. */
export const deliverKeptAnswers = (
  services: KeptAnswerServices,
  warned: Set<string> = new Set(),
): Effect.Effect<void> =>
  Effect.flatMap(services.database.approvals.heldAnswers, (held) =>
    Effect.forEach(held, (approval) => deliverOne(services, warned, approval), {
      discard: true,
    }),
  );

/**
 * Wakes each Session whose kept request a person decided or the clock expired,
 * for the life of the caller's scope: its queue, held behind the cut turn,
 * runs again, behind the resume an answer queued.
 */
export const startKeptSettledWakes = (
  services: KeptAnswerServices,
): Effect.Effect<never> =>
  Effect.forever(
    Effect.flatMap(services.database.approvals.nextKeptSettled, (sessions) =>
      Effect.forEach(
        sessions,
        (sessionId) => wakeSessionQueue(services, sessionId),
        { discard: true },
      ),
    ),
  );

/**
 * Hands each held answer to its Session for the life of the caller's scope:
 * a pass now, then one after each journal commit, which the end of every turn
 * makes, or once the approvals hold a new answer. The loop logs a pass that dies,
 * and the next one runs.
 */
export const startKeptAnswers = (
  services: KeptAnswerServices,
  commits: ObservationCommitSignal,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const warned = new Set<string>();
    return Effect.forever(
      Effect.gen(function* () {
        const generation = yield* commits.generation;
        const held = yield* services.database.approvals.nextHeld;
        yield* deliverKeptAnswers(services, warned).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("maia.node.kept_answer_pass_failed", cause),
          ),
        );
        yield* Effect.raceFirst(commits.awaitAfter(generation), held);
      }),
    );
  });
