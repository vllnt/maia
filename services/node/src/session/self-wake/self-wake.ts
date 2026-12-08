import { createHash } from "node:crypto";

import { Effect } from "effect";

import type {
  ConversationWake,
  QueueConversationWake,
} from "../../harness/conversation/index.js";
import { nodeAutomationActorId } from "../../node-automation/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  sendTurnRequest,
  type TurnRequestServices,
} from "../turn/application/index.js";

/**
 * One command per wake, so its receipt names the event. The activation's
 * inbox drops a repeated report before it reaches the Node.
 */
export const selfWakeCommandId = (sessionId: string, key: string): string =>
  `selfwake_${createHash("sha256").update(`${sessionId}\n${key}`).digest("hex").slice(0, 48)}`;

/** The actor of a Session's own wake: the Node, acting for that Session alone. */
export const selfWakeActorId = (sessionId: string): string =>
  nodeAutomationActorId("self-wake", sessionId);

/**
 * Queues a Session's wake as a turn through the same `turn.send` path as
 * every client (G-series self-wake): the Node acts for the Session, with a
 * command fixed by the wake, so the turn has its receipt, its events and a
 * parent's wake. A Session that is not running takes none. A write between
 * the revision read and the send moves the revision; one more try reads it
 * again.
 */
/** Who sends the wake: the Node, as `actorId`, to the Session. */
type WakeSender = {
  readonly actorId: string;
  readonly services: TurnRequestServices;
  readonly sessionId: string;
};

const sendWake = (
  { actorId, services, sessionId }: WakeSender,
  wake: ConversationWake,
) =>
  Effect.gen(function* () {
    const { session } = yield* services.database.showSession(sessionId);
    if (session.state !== "running") return;
    const sent = yield* sendTurnRequest(
      services,
      {
        method: "turn.send",
        parameters: {
          commandId: selfWakeCommandId(sessionId, wake.key),
          expectedRevision: session.revision,
          input: { text: wake.text, type: "text" },
          sessionId,
        },
      },
      actorId,
    );
    return sent.turn;
  });

const queueWakeAs =
  (
    services: TurnRequestServices,
    sessionId: string,
    actorId: string,
  ): QueueConversationWake =>
  (wake) => {
    const send = sendWake({ actorId, services, sessionId }, wake);
    return send.pipe(
      Effect.catchIf(
        (error: NodeRuntimeError) =>
          error.code === "storage_conflict" && error.retryable,
        () => send,
      ),
    );
  };

/** A Session's wake for its own background work. */
export const queueSelfWake = (
  services: TurnRequestServices,
  sessionId: string,
): QueueConversationWake =>
  queueWakeAs(services, sessionId, selfWakeActorId(sessionId));

/** The actor of a message's notice: the Node, acting for the recipient alone. */
export const messageWakeActorId = (sessionId: string): string =>
  nodeAutomationActorId("message-wake", sessionId);

/**
 * What a recipient's notice says. It names no sender and carries no message
 * text: the recipient reads its inbox itself. It fits the queue preview
 * whole, so the queue shows a pending notice whole.
 */
export const MESSAGE_NOTICE_TEXT =
  "[Maia message] Another Session messaged you. Read it with session_inbox_check, do what it asks, then acknowledge it with session_inbox_ack.";

/**
 * Wakes a message's recipient with one notice turn, queued behind any turn
 * it runs (turn.send's default delivery). While a notice still waits in its
 * queue, a later message adds none: one reading of the inbox finds both. A
 * recipient that is not running, or a host-authority Session, which takes no
 * prompt from this actor, takes none.
 */
export const queueMessageNotice = Effect.fn("SelfWake.queueMessageNotice")(
  function* (
    services: TurnRequestServices,
    recipientSessionId: string,
    messageId: string,
  ) {
    const { queue } =
      yield* services.database.readTurnQueue(recipientSessionId);
    if (queue.some(({ inputPreview }) => inputPreview === MESSAGE_NOTICE_TEXT))
      return;
    return yield* queueWakeAs(
      services,
      recipientSessionId,
      messageWakeActorId(recipientSessionId),
    )({
      adopted: false,
      key: `message:${messageId}`,
      text: MESSAGE_NOTICE_TEXT,
    });
  },
);
