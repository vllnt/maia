import { Effect, Option } from "effect";

import {
  readUpdateBlockers,
  type UpdateBlockerReads,
} from "../../node-update/idle/index.js";
import type { NodeUpdateDatabaseOperations } from "../../node-update/index.js";
import {
  type PolicyReading,
  readCheck,
  readPolicyWith,
  readWaiting,
  setPolicyWith,
  type UpdatePolicy,
  type UpdaterCheck,
} from "../../remote/update/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import { decodePolicyChange, receiptOf } from "./decode.js";
import type { OnHost } from "./operations.js";

/** The policy word as clients read it, with the revision of its stream; a file the machine cannot read shows as `manual` and `unreadable`. */
const policyView = (
  revision: string,
  { policy, unreadable }: PolicyReading,
) => ({
  revision,
  ...(unreadable === undefined ? {} : { unreadable }),
  value: policy,
});

/** The JSON null a result carries for a value it does not have yet. */
const nil = Option.getOrNull(Option.none());

const orNil = <TValue>(value: TValue | undefined) =>
  Option.getOrNull(Option.fromUndefinedOr(value));

/** The pause as `check` reports it: null when updates run, else an object that holds the reason when there is one. */
const pausedView = ({ paused, reason }: UpdaterCheck) => {
  if (!paused) return nil;
  return reason === undefined ? {} : { reason };
};

export const policyReadOf = (
  database: NodeUpdateDatabaseOperations,
  onHost: OnHost,
) =>
  Effect.zipWith(
    database.readNodeUpdatePolicyRevision,
    onHost(readPolicyWith),
    policyView,
  );

export const policySetOf =
  (database: NodeUpdateDatabaseOperations, onHost: OnHost) =>
  (
    actorId: string,
    input: {
      readonly commandId: string;
      readonly revision: string;
      readonly value: UpdatePolicy;
    },
  ) =>
    Effect.map(
      database.recordNodeUpdatePolicy(
        actorId,
        input,
        onHost((files) => setPolicyWith(files, input.value)),
      ),
      (stored) => ({
        ...decodePolicyChange(stored.resultJson),
        ...receiptOf(stored),
      }),
    );

/** What the updater's last run found, with what a client needs to judge it: the version running, the policy and the pause. `web` is what the updater remembers about the web app of this machine, null when it remembers nothing. */
export const checkOf = (
  database: NodeUpdateDatabaseOperations,
  onHost: OnHost,
  identity: { readonly current: string; readonly profile: string },
) =>
  Effect.zipWith(
    Effect.all([
      database.readNodeUpdateRevision,
      database.readNodeUpdatePolicyRevision,
    ]),
    onHost((files) => readCheck(files, identity.profile)),
    ([revision, policyRevision], seen: UpdaterCheck) => ({
      available: orNil(seen.available?.version),
      channel: seen.channel,
      checkedAt: orNil(seen.available?.checkedAt),
      current: identity.current,
      node: orNil(seen.node),
      paused: pausedView(seen),
      policy: policyView(policyRevision, seen.policy),
      requested: orNil(seen.requested),
      revision,
      web:
        seen.web === undefined
          ? nil
          : {
              failure: orNil(seen.web.failure),
              live: orNil(seen.web.live),
            },
    }),
  );

/** The update store beside the two Session reads the status takes from the Node's own stores. */
export type NodeUpdateStores = NodeUpdateDatabaseOperations &
  UpdateBlockerReads<NodeRuntimeError>;

/**
 * Whether an update can restart this Node now (D-410): the Sessions that block
 * it, read from the Node's own stores with the rule the updater's drain
 * applies, beside the release the updater deferred for this Node as busy. The
 * updater records neither its settings nor how the last update ended yet, so
 * both are null.
 */
export const statusOf = (
  database: NodeUpdateStores,
  onHost: OnHost,
  profile: string,
) =>
  Effect.all([
    readUpdateBlockers(database),
    onHost((files) => readWaiting(files, profile)),
  ]).pipe(
    Effect.map(([blockers, waiting]) => ({
      ...blockers,
      idle: blockers.blockingTotal === 0,
      last: nil,
      settings: nil,
      waiting: orNil(waiting),
    })),
  );
