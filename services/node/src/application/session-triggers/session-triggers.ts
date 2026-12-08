import type { LocalNodeSuccessResult } from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { SessionControlRequest } from "../../runtime/node-api/request/index.js";
import {
  executeTriggerRequestAs,
  type TriggerDatabaseOperations,
  type TriggerRequest,
} from "../../trigger/index.js";

/** The trigger storage a Session's own requests reach. */
export type SessionTriggerServices = Pick<
  TriggerDatabaseOperations,
  "executeTriggerRequest" | "readTriggerOwners" | "replayTriggerCancel"
>;

/** The Session a request acts for: its actor, its own Session and Project, and how its refusal reads. */
export type TriggerOwner = {
  readonly actorId: string;
  readonly deny: (scope: string) => Effect.Effect<never, NodeRuntimeError>;
  /** Empty for a Session of no Project. */
  readonly projectId: string;
  readonly sessionId: string;
};

type CancelRequest = Extract<
  TriggerRequest,
  { readonly method: "trigger.cancel" }
>;
type ListRequest = Extract<TriggerRequest, { readonly method: "trigger.list" }>;

export const isOwnTriggerRequest = (
  request: SessionControlRequest,
): request is TriggerRequest => request.method.startsWith("trigger.");

const OWN_TRIGGERS =
  "arms its own Session's triggers, shows them, cancels the ones it armed, and lists its own Project's; no other.";

type OwnerRecord = Effect.Success<
  ReturnType<SessionTriggerServices["readTriggerOwners"]>
>[number];

/** A trigger on the owner's Session, whoever armed it. */
const wakesOwner =
  (owner: TriggerOwner) =>
  (record: OwnerRecord): boolean =>
    record?.sessionId === owner.sessionId;

/** A trigger the owner armed itself, which its cancel may end; never one a person armed on it. */
const armedByOwner =
  (owner: TriggerOwner) =>
  (record: OwnerRecord): boolean =>
    wakesOwner(owner)(record) &&
    record?.origin === "agent" &&
    record.createdBy === owner.actorId;

/**
 * Passes when `owns` holds for every named trigger. Another Session's
 * trigger and an unknown one are `role_denied` alike, so a refusal reveals
 * nothing about other Sessions; one refused ID refuses the whole request.
 */
const requireOwnTriggers = (
  triggers: SessionTriggerServices,
  owns: (record: OwnerRecord) => boolean,
  input: {
    readonly owner: TriggerOwner;
    readonly triggerIds: readonly string[];
  },
) =>
  triggers
    .readTriggerOwners(input.triggerIds)
    .pipe(
      Effect.flatMap((records) =>
        records.every(owns) ? Effect.void : input.owner.deny(OWN_TRIGGERS),
      ),
    );

/** A list of the owner's triggers by default, or a read of its own Project's; none for any other. */
const ownTriggerList = (
  owner: TriggerOwner,
  request: ListRequest,
): ListRequest | undefined => {
  const { projectId, sessionId } = request.parameters;
  if (projectId !== undefined)
    return owner.projectId.length > 0 && projectId === owner.projectId
      ? request
      : undefined;
  if (sessionId !== undefined && sessionId !== owner.sessionId)
    return undefined;
  return {
    ...request,
    parameters: { ...request.parameters, sessionId: owner.sessionId },
  };
};

/** Runs a request the owner may make, as the owner, arming with origin `agent`. */
const asAgent = (
  triggers: SessionTriggerServices,
  owner: TriggerOwner,
  request: TriggerRequest,
) =>
  executeTriggerRequestAs(
    triggers,
    { actorId: owner.actorId, origin: "agent" },
    request,
  );

/**
 * A cancel of the triggers the owner armed itself: a trigger a person armed
 * on its Session is the person's to end. A retried cancel replays its first
 * result before the ownership check, as a person's retry does.
 */
const cancelOwnTriggers = (
  triggers: SessionTriggerServices,
  owner: TriggerOwner,
  request: CancelRequest,
) =>
  triggers.replayTriggerCancel(owner.actorId, request).pipe(
    Effect.flatMap((replayed) =>
      replayed === undefined
        ? requireOwnTriggers(triggers, armedByOwner(owner), {
            owner,
            triggerIds: request.parameters.triggerIds,
          }).pipe(Effect.andThen(asAgent(triggers, owner, request)))
        : Effect.succeed(replayed),
    ),
  );

/**
 * A Session's own triggers, as the Session, with `agent` as their origin:
 * it arms one on itself, lists its own or its Project's, shows its own, and
 * cancels the ones it armed.
 */
export const executeOwnTriggers = (
  triggers: SessionTriggerServices,
  owner: TriggerOwner,
  request: TriggerRequest,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> => {
  switch (request.method) {
    case "trigger.cancel":
      return cancelOwnTriggers(triggers, owner, request);
    case "trigger.create":
      return request.parameters.sessionId === owner.sessionId
        ? asAgent(triggers, owner, request)
        : owner.deny(OWN_TRIGGERS);
    case "trigger.list": {
      const owned = ownTriggerList(owner, request);
      return owned === undefined
        ? owner.deny(OWN_TRIGGERS)
        : asAgent(triggers, owner, owned);
    }
    case "trigger.show":
      return requireOwnTriggers(triggers, wakesOwner(owner), {
        owner,
        triggerIds: [request.parameters.triggerId],
      }).pipe(Effect.andThen(asAgent(triggers, owner, request)));
  }
};
