import { createHash } from "node:crypto";

import { Effect } from "effect";

import { gatewayHttpClientLayer } from "../connection/index.js";
import {
  makeGithubClient,
  type PrWake,
  startPrWatcher,
} from "../github/index.js";
import { nodeAutomationActorId } from "../node-automation/index.js";
import {
  sendTurnRequest,
  type TurnRequestServices,
} from "../session/turn/application/index.js";

import type { ControlServices } from "./control-services.js";
import { turnRequestServices } from "./feature-handlers.js";

/** One command per Session state and event set, so a retried wake never sends the same request twice. */
const wakeCommandId = (
  linkId: string,
  eventKeys: readonly string[],
  sessionRevision: string,
): string =>
  `prwake_${createHash("sha256")
    .update(JSON.stringify([linkId, eventKeys, sessionRevision]))
    .digest("hex")
    .slice(0, 48)}`;

/**
 * Sends the wake as a turn on the linked Session, as the watcher and not the
 * operator: holds, guards, the queue bound and the Session's revision apply
 * as for any client, and the receipt names the watcher. A Session that is not
 * running hears nothing now; the event stays unmarked for a later poll.
 */
export const makePrWake =
  (services: TurnRequestServices): PrWake =>
  (input) =>
    Effect.gen(function* () {
      const { eventKeys, linkId, sessionId, text } = input;
      const { session } = yield* services.database.showSession(sessionId);
      if (session.state !== "running") return "not_running" as const;
      const { revision } = session;
      yield* sendTurnRequest(
        services,
        {
          method: "turn.send",
          parameters: {
            commandId: wakeCommandId(linkId, eventKeys, revision),
            expectedRevision: revision,
            input: { text, type: "text" },
            sessionId,
          },
        },
        nodeAutomationActorId("pr-watcher", linkId),
      );
      return "delivered" as const;
    });

/**
 * Polls watched pull requests for the life of the caller's scope. A Node with
 * no secret store has no App key to poll with and starts no watcher.
 */
export const startGithubWatcher = (services: ControlServices) => {
  const { database, secrets } = services;
  return secrets === undefined
    ? Effect.void
    : makeGithubClient().pipe(
        Effect.provide(gatewayHttpClientLayer),
        Effect.flatMap((client) =>
          startPrWatcher({
            client,
            secrets,
            store: database,
            wake: makePrWake(turnRequestServices(services)),
          }),
        ),
      );
};
