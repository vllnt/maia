import { createHash } from "node:crypto";

import { Effect } from "effect";

import type { QueueConversationWake } from "../../harness/conversation/index.js";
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
export const queueSelfWake =
  (services: TurnRequestServices, sessionId: string): QueueConversationWake =>
  (wake) => {
    const send = Effect.gen(function* () {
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
        selfWakeActorId(sessionId),
      );
      return sent.turn;
    });
    return send.pipe(
      Effect.catchIf(
        (error: NodeRuntimeError) =>
          error.code === "storage_conflict" && error.retryable,
        () => send,
      ),
    );
  };
