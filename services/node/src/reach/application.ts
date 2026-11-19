import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Deferred, Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  makeReachController,
  type OpenReach,
  type ReachController,
} from "./controller.js";
import type { ReachDatabaseOperations } from "./database-operations.js";
import type { ReachConfirmation } from "./store.js";

/** Makes the live listener match the stored setting, whichever request or start stored it. */
const reconcile = (
  controller: ReachController,
  database: ReachDatabaseOperations,
) => database.readReach.pipe(Effect.flatMap(controller.apply));

/**
 * Precondition: the transport authenticated the operator, a person, and passes
 * the actor. A confirmation commits the setting and its receipt, then applies
 * it without a restart (D-230). The receipt precedes the bind, so
 * `applied` carries the bind's outcome and `show` reports it later. A retry
 * replays the receipt and reconciles again, which is idempotent, so its
 * `applied` is the live state too.
 */
const makeReachOperations = (
  controller: ReachController,
  database: ReachDatabaseOperations,
) => ({
  confirm: (actorId: string, request: ReachConfirmation) =>
    Effect.gen(function* () {
      const receipt = yield* database.confirmReach(actorId, request);
      return { ...receipt, applied: yield* reconcile(controller, database) };
    }),
  preview: (
    actorId: string,
    input: Parameters<ReachDatabaseOperations["previewReach"]>[1],
  ) =>
    Effect.map(database.previewReach(actorId, input), (preview) =>
      preview.change.bind === undefined
        ? preview
        : { ...preview, transport: "cleartext-http" as const },
    ),
  show: Effect.zipWith(
    database.readReach,
    controller.status,
    (setting, live) => ({
      ...setting,
      ...live,
    }),
  ),
});

/**
 * Makes the reach operations of one Node. The listener opens once `start`
 * supplies its opener, because the opener needs the server that these
 * operations serve.
 */
export const makeReach = Effect.fn("Reach.make")(function* (
  database: ReachDatabaseOperations,
) {
  const opener = yield* Deferred.make<OpenReach>();
  const controller = yield* makeReachController((bind) =>
    Deferred.await(opener).pipe(Effect.flatMap((open) => open(bind))),
  );
  return {
    ...makeReachOperations(controller, database),
    /** Applies the stored setting at Node start. A bind that fails to open or a setting that will not read leaves the Node on loopback and never stops it. */
    start: (open: OpenReach) =>
      Deferred.succeed(opener, open).pipe(
        Effect.andThen(reconcile(controller, database)),
        Effect.catch((error) =>
          Effect.logWarning(
            "maia.node.reach_unreadable",
            new Map<string, unknown>([["code", error.code]]),
          ),
        ),
      ),
  };
});

export type ReachService = Effect.Success<ReturnType<typeof makeReach>>;

export type ReachRequestServices = {
  readonly profile: string;
  /** Absent where the Node composes no listener. */
  readonly reach?: ReachService;
};

type ReachRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `node.reach.${string}` }
>;
type ReachResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `node.reach.${string}` }
>;

const run = (
  reach: ReachService,
  actorId: string,
  request: ReachRequest,
): Effect.Effect<ReachResult, NodeRuntimeError> => {
  switch (request.method) {
    case "node.reach.show":
      return Effect.map(reach.show, (shown) => ({
        ...shown,
        method: request.method,
      }));
    case "node.reach.preview":
      return Effect.map(
        reach.preview(actorId, request.parameters),
        (preview) => ({
          ...preview,
          method: request.method,
        }),
      );
    case "node.reach.confirm":
      return Effect.map(
        reach.confirm(actorId, request.parameters),
        (receipt) => ({
          ...receipt,
          method: request.method,
        }),
      );
  }
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Reach requires an authenticated operator without an Invocation attachment.",
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. Every reach operation, a read as much as a change, needs that
 * operator; an attached principal is never upgraded.
 */
export const executeReachRequest = Effect.fn("Reach.executeRequest")(function* (
  services: ReachRequestServices,
  request: ReachRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<ReachResult, NodeRuntimeError> {
  const { profile, reach } = services;
  if (reach === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node does not manage its reach.",
      ),
    );
  if (invocationCredential !== undefined)
    return yield* Effect.fail(operatorRequired());
  const client = yield* showAuthenticatedClientContext(profile);
  if (client.attachmentUsed || client.principal.kind !== "client")
    return yield* Effect.fail(operatorRequired());
  return yield* run(reach, client.actorId, request);
});
