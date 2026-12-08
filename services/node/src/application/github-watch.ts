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
import {
  startTriggerClock,
  startTriggerWakes,
  type TriggerWakeSend,
} from "../trigger/index.js";

import type { ControlServices } from "./control-services.js";
import {
  sendingTurnServices,
  startConnectionUpkeep,
  startKeptAnswerDelivery,
  startParentWake,
} from "./feature-handlers.js";
import { controlServices, type NodeApiResources } from "./node-api.js";
import { executeRoutinePrincipalRequest } from "./routine-request.js";
import { startUsageLimitRecovery } from "./usage-limit/index.js";

/**
 * Sends the wake as a turn on the linked Session, as the watcher and not the
 * operator: holds, guards, the queue bound and the Session's revision apply
 * as for any client. With a person's send services, the send resumes or
 * starts a Session that does not run first, so an idle Session hears the
 * event too.
 * The batch and the Session's revision name the command, so a retry at the
 * same revision replays, and one after a stop runs its own resume.
 */
export const makePrWake =
  (services: TurnRequestServices): PrWake =>
  ({ commandIdAt, linkId, sessionId, text }) =>
    Effect.gen(function* () {
      const { session } = yield* services.database.showSession(sessionId);
      const commandId = commandIdAt(session.revision);
      const sent = yield* sendTurnRequest(
        services,
        {
          method: "turn.send",
          parameters: {
            commandId,
            expectedRevision: session.revision,
            input: { text, type: "text" },
            sessionId,
          },
        },
        nodeAutomationActorId("pr-watcher", linkId),
      );
      return sent.turn.id;
    });

/**
 * Sends a fired trigger's wake as a turn on its Session, as the Node for
 * that trigger: holds, guards, the queue bound and the Session's revision
 * apply as for any client. A trigger that asks to steer goes into the
 * running turn; any other waits in the queue. With a person's send
 * services, a batch with a person's trigger resumes a stopped Session; a
 * batch of the Session's own triggers never does, so a person's stop wins.
 */
export const makeTriggerWake =
  ({ resumeForSend, ...held }: TurnRequestServices): TriggerWakeSend =>
  ({ commandIdAt, delivery, resume, sessionId, text, triggerId }) =>
    Effect.gen(function* () {
      const services: TurnRequestServices =
        resume && resumeForSend !== undefined
          ? { ...held, resumeForSend }
          : held;
      const { session } = yield* services.database.showSession(sessionId);
      const sent = yield* sendTurnRequest(
        services,
        {
          method: "turn.send",
          parameters: {
            commandId: commandIdAt(session.revision),
            ...(delivery === "now" ? { delivery } : {}),
            expectedRevision: session.revision,
            input: { text, type: "text" },
            sessionId,
          },
        },
        nodeAutomationActorId("trigger", triggerId),
      );
      return sent.turn.id;
    });

/** Delivers fired triggers' wakes, which resume a stopped Session as a person's send does. */
const startNodeTriggerWakes = (resources: NodeApiResources) =>
  sendingTurnServices(controlServices(resources)).pipe(
    Effect.provideService(RepositoryInspector, resources.inspector),
    Effect.flatMap((turns) =>
      startTriggerWakes({
        send: makeTriggerWake(turns),
        store: resources.database,
      }),
    ),
  );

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
    const turns = yield* sendingTurnServices(services);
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
      wake: makePrWake(turns),
    });
  });
};

/** The Node's watcher, whose wakes resume or start a Session as a person's send does. */
const startNodeGithubWatcher = (resources: NodeApiResources) =>
  startGithubWatcher(controlServices(resources)).pipe(
    Effect.provideService(RepositoryInspector, resources.inspector),
  );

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
    Effect.andThen(startNodeGithubWatcher(resources)),
    Effect.andThen(startParentWake(controlServices(resources))),
    Effect.andThen(startTriggerClock(resources.database)),
    Effect.andThen(startNodeTriggerWakes(resources)),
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
