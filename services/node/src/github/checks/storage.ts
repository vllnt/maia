import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  PR_CHECK_RERUN_AGGREGATE_TYPE,
  type PrChecksRerunConfirmParameters,
  type PrChecksRerunConfirmResult,
  prChecksRerunConfirmResultSchema,
} from "@maiaos/protocol";
import { Option, Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { listAggregateEvents } from "../../events/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  appendDerivedEvent,
  commitCommand,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";

const METHOD = "pr.checks.rerun.confirm";

/** Reruns one head commit of a pull request takes, through any link. */
export const CHECK_RERUNS_PER_HEAD = 3;

/** What a confirmed rerun did: the head it read and the runs the code host accepted. */
export type RerunDone = {
  readonly headSha: string;
  readonly linkId: string;
  readonly rerun: readonly number[];
};

/** A pull request's head commit, whatever link names the pull request: `pull` is its repository in lower case and its number. */
export type RerunHead = { readonly headSha: string; readonly pull: string };

/** One stream per pull request and head commit; its revision counts that head's reruns. */
export const rerunStreamId = ({ headSha, pull }: RerunHead): string =>
  `prrerun_${createHash("sha256").update(`${pull}\n${headSha}`).digest("hex").slice(0, 40)}`;

/** The reruns a pull request's head has taken. */
export const rerunCount = (database: DatabaseSync, head: RerunHead): number =>
  Number(
    getAggregateRevision(database, {
      aggregateId: rerunStreamId(head),
      aggregateType: PR_CHECK_RERUN_AGGREGATE_TYPE,
    }) ?? "0",
  );

/** A retry is the same confirmation: the same actor, command, link and preview digest. */
const identityOf = (
  actorId: string,
  parameters: PrChecksRerunConfirmParameters,
) => ({
  actorId,
  commandId: parameters.commandId,
  method: METHOD,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.github/checks-rerun/v1",
        actorId,
        METHOD,
        [parameters.commandId, parameters.linkId, parameters.inputDigest],
      ]),
    )
    .digest("hex"),
});

const doneSchema = Schema.Struct({
  headSha: Schema.String,
  linkId: Schema.String,
  rerun: Schema.Array(Schema.Number),
});
const decodeDone = Schema.decodeUnknownSync(Schema.fromJsonString(doneSchema));

const resultOf = (
  parameters: PrChecksRerunConfirmParameters,
  persisted: PersistedCommandResult,
): PrChecksRerunConfirmResult => {
  if (persisted.method !== METHOD)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier was already used for another request.",
    );
  return prChecksRerunConfirmResultSchema.parse({
    ...decodeDone(persisted.resultJson),
    actorId: persisted.actorId,
    commandId: parameters.commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    inputDigest: parameters.inputDigest,
    method: METHOD,
    receipt: commandReceiptFromPersisted(parameters.commandId, persisted),
    scope: "job-and-dependents",
  });
};

/** The first result of a confirmation whose command id ran already; none for a new one. */
export const replayRerun = (
  database: DatabaseSync,
  actorId: string,
  parameters: PrChecksRerunConfirmParameters,
): PrChecksRerunConfirmResult | undefined => {
  const existing = findPersistedCommand(
    database,
    identityOf(actorId, parameters),
  );
  return existing === undefined ? undefined : resultOf(parameters, existing);
};

const CLAIMED = "pr.checks.rerun.claimed";
const REFUSED = "pr.checks.rerun.refused";

/** One stream per actor and command: its claim before the Node asks the code host, then its receipt. */
const claimStreamId = (actorId: string, commandId: string): string =>
  `prrerun_${createHash("sha256").update(`claim\n${actorId}\n${commandId}`).digest("hex").slice(0, 40)}`;

const claimPayloadSchema = Schema.Struct({ jobs: Schema.Array(Schema.Number) });
const decodeClaimPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(claimPayloadSchema),
);

/**
 * What an earlier attempt of a command left without a receipt: nothing, a
 * claim whose answer the Node never recorded, or a rerun the code host
 * refused. `jobs` is what the claim named, while the journal keeps it.
 */
export type RerunClaim =
  | {
      readonly jobs?: readonly number[];
      readonly state: "claimed" | "refused";
    }
  | { readonly state: "none" };

/** The claim a command left, read before anything asks the code host again. */
export const rerunClaim = (
  database: DatabaseSync,
  actorId: string,
  commandId: string,
): RerunClaim => {
  const identity = {
    aggregateId: claimStreamId(actorId, commandId),
    aggregateType: PR_CHECK_RERUN_AGGREGATE_TYPE,
  };
  if (getAggregateRevision(database, identity) === undefined)
    return { state: "none" };
  const events = listAggregateEvents(database, {
    ...identity,
    afterAggregateSequence: "0",
    limit: 3,
  });
  const claimed = events.find(({ eventType }) => eventType === CLAIMED);
  const jobs =
    claimed === undefined
      ? undefined
      : Option.getOrUndefined(decodeClaimPayload(claimed.payloadJson))?.jobs;
  return {
    ...(jobs === undefined ? {} : { jobs }),
    state: events.some(({ eventType }) => eventType === REFUSED)
      ? "refused"
      : "claimed",
  };
};

/** The head's rerun count, when it has room for one more; at its bound, `saturated`. */
const requireRoomForRerun = (database: DatabaseSync, head: RerunHead): void => {
  if (rerunCount(database, head) < CHECK_RERUNS_PER_HEAD) return;
  throw makeNodeRuntimeError(
    "saturated",
    `A head commit takes ${String(CHECK_RERUNS_PER_HEAD)} reruns at most; push a new commit to rerun again.`,
    true,
  );
};

type RerunClaimInput = {
  readonly actorId: string;
  readonly head: RerunHead;
  readonly jobs: readonly number[];
  readonly now: string;
  readonly parameters: PrChecksRerunConfirmParameters;
};

/**
 * Claims a rerun before the Node asks the code host, in one transaction: a slot
 * of the head's bound, and the command's own claim of its jobs. A crash after
 * this leaves the claim, so a retry never asks the code host again.
 */
export const claimRerun = (
  database: DatabaseSync,
  { actorId, head, jobs, now, parameters }: RerunClaimInput,
): void => {
  inImmediateTransaction(database, () => {
    requireRoomForRerun(database, head);
    appendDerivedEvent(database, {
      aggregateId: rerunStreamId(head),
      aggregateType: PR_CHECK_RERUN_AGGREGATE_TYPE,
      kind: CLAIMED,
      payloadJson: JSON.stringify({ jobs }),
      recordedAt: now,
    });
    appendDerivedEvent(database, {
      aggregateId: claimStreamId(actorId, parameters.commandId),
      aggregateType: PR_CHECK_RERUN_AGGREGATE_TYPE,
      kind: CLAIMED,
      payloadJson: JSON.stringify({ jobs }),
      recordedAt: now,
    });
  });
};

/** Marks a claim the code host refused outright: no job of it reruns. Its slot stays spent. */
export const refuseRerun = (
  database: DatabaseSync,
  {
    actorId,
    commandId,
    now,
  }: {
    readonly actorId: string;
    readonly commandId: string;
    readonly now: string;
  },
): void => {
  inImmediateTransaction(database, () => {
    appendDerivedEvent(database, {
      aggregateId: claimStreamId(actorId, commandId),
      aggregateType: PR_CHECK_RERUN_AGGREGATE_TYPE,
      kind: REFUSED,
      payloadJson: "{}",
      recordedAt: now,
    });
  });
};

type RerunRecord = {
  readonly actorId: string;
  readonly done: RerunDone;
  readonly now: string;
  readonly parameters: PrChecksRerunConfirmParameters;
};

/**
 * Journals the receipt of a claimed rerun on its command's stream, with a
 * `pr.checks.rerun` event: the runs the code host accepted, ids alone, never
 * a log. A command id that ran already returns its first result.
 */
export const recordRerun = (
  database: DatabaseSync,
  { actorId, done, now, parameters }: RerunRecord,
): PrChecksRerunConfirmResult => {
  const replayed = replayRerun(database, actorId, parameters);
  if (replayed !== undefined) return replayed;
  const aggregateId = claimStreamId(actorId, parameters.commandId);
  const json = JSON.stringify(done);
  return resultOf(
    parameters,
    commitCommand(
      database,
      {
        ...identityOf(actorId, parameters),
        aggregateId,
        aggregateType: PR_CHECK_RERUN_AGGREGATE_TYPE,
        eventPayloadJson: json,
        eventType: "pr.checks.rerun",
        expectedRevision: 1n,
        resultJson: json,
        targetId: aggregateId,
        targetType: PR_CHECK_RERUN_AGGREGATE_TYPE,
      },
      now,
    ),
  );
};
