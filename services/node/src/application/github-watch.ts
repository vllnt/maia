import { createHash } from "node:crypto";

import { Effect } from "effect";

import { gatewayHttpClientLayer } from "../connection/index.js";
import {
  makeGithubClient,
  type PrWake,
  startPrWatcher,
} from "../github/index.js";
import { nodeAutomationActorId } from "../node-automation/index.js";
import { RepositoryInspector } from "../project-workspace/repository/index.js";
import { startRoutineScheduler } from "../routine/runner/index.js";
import {
  sendTurnRequest,
  type TurnRequestServices,
} from "../session/turn/application/index.js";
import { startTriggerClock } from "../trigger/index.js";

import type { ControlServices } from "./control-services.js";
import {
  sendingTurnServices,
  startConnectionUpkeep,
  startKeptAnswerDelivery,
  startParentWake,
  turnRequestServices,
} from "./feature-handlers.js";
import { controlServices, type NodeApiResources } from "./node-api.js";
import { executeRoutinePrincipalRequest } from "./routine-request.js";
import { startUsageLimitRecovery } from "./usage-limit/index.js";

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
 * Polls watched pull requests for the life of the caller's scope: a link
 * without a Connection through the host's `gh` (D-461), a link with one as
 * its App installation. A Node with no secret store reads no App link, one
 * that composes no `gh` reader reads no host link, and one with neither
 * starts no watcher.
 */
export const startGithubWatcher = (services: ControlServices) => {
  const { database, githubHost, secrets } = services;
  if (githubHost === undefined && secrets === undefined) return Effect.void;
  return Effect.gen(function* () {
    const app =
      secrets === undefined
        ? undefined
        : {
            client: yield* makeGithubClient().pipe(
              Effect.provide(gatewayHttpClientLayer),
            ),
            secrets,
          };
    yield* startPrWatcher({
      ...(app === undefined ? {} : { app }),
      ...(githubHost === undefined ? {} : { host: githubHost }),
      store: database,
      wake: makePrWake(turnRequestServices(services)),
    });
  });
};

/** Sessions wake without a person once the Node accepts requests: Routines fire, watched PRs send events, child turns wake a parent, triggers fire, kept answers arrive. */
export const startSessionWakes = (resources: NodeApiResources) =>
  startRoutineScheduler({
    attachSession: resources.database.attachRoutineFireSession,
    execute: (principal, request) =>
      executeRoutinePrincipalRequest(
        controlServices(resources),
        principal,
        request,
      ).pipe(Effect.provideService(RepositoryInspector, resources.inspector)),
    judgeFire: resources.database.judgeRoutineFire,
    ...(resources.routinePrecheck === undefined
      ? {}
      : { precheck: resources.routinePrecheck.run }),
    store: resources.database,
  }).pipe(
    Effect.andThen(startGithubWatcher(controlServices(resources))),
    Effect.andThen(startParentWake(controlServices(resources))),
    Effect.andThen(startTriggerClock(resources.database)),
    Effect.andThen(startKeptAnswerDelivery(controlServices(resources))),
    Effect.andThen(startConnectionUpkeep(controlServices(resources))),
    Effect.andThen(
      sendingTurnServices(controlServices(resources)).pipe(
        Effect.provideService(RepositoryInspector, resources.inspector),
        Effect.flatMap((turns) =>
          startUsageLimitRecovery(resources.database, turns),
        ),
      ),
    ),
  );
