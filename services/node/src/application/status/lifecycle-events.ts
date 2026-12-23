import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Config, Effect, type Layer } from "effect";

import { showAuthenticatedClientContext } from "../../invocation-context/index.js";
import { listUpdates, updatesSelectingThisNode } from "../../release/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type HostCapacity,
  type HostPlacement,
  makeSessionHeadroom,
} from "../../session/admission/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import { makePinnedFetch, startWebhookEngine } from "../../webhooks/index.js";

/** Starts webhook delivery, journals `node.started`, then `update.done` for each update that selected this release; a failure logs a warning. */
export const announceReady = (
  input: {
    readonly options: { readonly nodeExecutablePath?: string };
    readonly paths: { readonly profile: string };
  },
  database: NodeDatabaseResource,
) =>
  Effect.gen(function* () {
    yield* startWebhookDelivery(input.paths.profile, database);
    yield* database.recordNodeStarted;
    const { nodeExecutablePath: modulePath } = input.options;
    if (modulePath === undefined) return;
    const selected = yield* updatesSelectingThisNode({
      list: listUpdates,
      modulePath,
      profile: input.paths.profile,
    }).pipe(Effect.provide(NodeFileSystem.layer));
    yield* Effect.forEach(selected, ({ id, to }) =>
      database.recordUpdateDone({ to, updateId: id }),
    );
  }).pipe(
    Effect.catch(() => Effect.logWarning("maia.node.lifecycle_event_failed")),
  );

type StoppingJournal = Pick<NodeDatabaseResource, "recordNodeStopping">;
type RefusalJournal = Pick<NodeDatabaseResource, "recordAdmissionRefused">;

/** Journals `node.stopping`, then logs the drain; a journal failure logs a warning. */
export const announceStopping = (database: StoppingJournal) =>
  database.recordNodeStopping("stop").pipe(
    Effect.catch(() => Effect.logWarning("maia.node.lifecycle_event_failed")),
    Effect.andThen(Effect.logInfo("maia.node.draining")),
  );

/** Wraps the wait for a stop so it journals `node.stopping` when it ends by a stop request, a failure or a signal's interruption. */
export const untilStopped =
  (database: StoppingJournal) =>
  <TValue, TError>(wait: Effect.Effect<TValue, TError>) =>
    wait.pipe(Effect.ensuring(announceStopping(database)));

/** Wraps a refusing check: a saturated refusal gets an `admission.refused` row, then fails as before. */
export const journalRefusals = (
  check: Effect.Effect<void, NodeRuntimeError>,
  scope: string,
  database: RefusalJournal,
): Effect.Effect<void, NodeRuntimeError> =>
  check.pipe(
    Effect.tapError((error) =>
      error.code === "saturated"
        ? database
            .recordAdmissionRefused({ reasonClass: "saturated", scope })
            .pipe(Effect.ignore)
        : Effect.void,
    ),
  );

/**
 * The host checks a new Session and a new turn pass, each refusal journaled
 * under its own scope. The peek passes through: it answers and journals nothing.
 */
export const journalHeadrooms = (
  checks: {
    readonly memory: Effect.Effect<void, NodeRuntimeError>;
    readonly peek: Effect.Effect<HostPlacement>;
    readonly session: Effect.Effect<void, NodeRuntimeError>;
  },
  database: RefusalJournal,
) => ({
  headroom: journalRefusals(checks.session, "session.headroom", database),
  hostPlacement: checks.peek,
  memoryHeadroom: journalRefusals(checks.memory, "turn.headroom", database),
});

/** What `journalHeadrooms` answers with. */
export type Headrooms = ReturnType<typeof journalHeadrooms>;

/** The checks of `journalHeadrooms` over `host`: the live host, or the host Layer a test gives. */
export const makeJournaledHeadrooms = (
  stateDirectory: string,
  host: "live" | Layer.Layer<HostCapacity>,
  database: NodeDatabaseResource,
) =>
  Effect.map(
    makeSessionHeadroom(stateDirectory, host, database.recordMemoryChanged),
    (checks) => journalHeadrooms(checks, database),
  );

type ClientContext = {
  readonly actorId: string;
  readonly attachmentUsed: boolean;
  readonly principal: { readonly kind: string };
};

/** A send passes when the profile's current client is the hook's creator, unattached; any read failure denies. */
export const webhookAuthorizer =
  (show: () => Effect.Effect<ClientContext, unknown>) =>
  (actorId: string): Effect.Effect<boolean> =>
    show().pipe(
      Effect.map(
        (client) =>
          client.actorId === actorId &&
          !client.attachmentUsed &&
          client.principal.kind === "client",
      ),
      Effect.catch(() => Effect.succeed(false)),
    );

/** Starts webhook delivery for the Node's scope; a send checks that the hook's creator is the profile's current operator client, and the engine checks that the hook is still active. */
export const startWebhookDelivery = (
  profile: string,
  database: NodeDatabaseResource,
) => {
  const { webhookEngineStore: store } = database;
  const authorize = webhookAuthorizer(() =>
    showAuthenticatedClientContext(profile),
  );
  return startWebhookEngine({
    database: store.database,
    services: Effect.succeed({
      authorize,
      fetch: (allowPrivate) => makePinnedFetch({ allowPrivate }),
      nodeId: store.nodeId,
      secret: (name) =>
        Config.String(name).pipe(
          Config.withDefault(""),
          Effect.orElseSucceed(() => ""),
        ),
    }),
    store,
  });
};
