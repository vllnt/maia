import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  PR_CHECK_RERUN_AGGREGATE_TYPE,
  type PrChecksRerunConfirmParameters,
  type PrChecksRerunConfirmResult,
  prChecksRerunConfirmResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommand,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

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

type RerunRecord = {
  readonly actorId: string;
  readonly done: RerunDone;
  readonly head: RerunHead;
  readonly now: string;
  readonly parameters: PrChecksRerunConfirmParameters;
};

/** The head's rerun count, when it has room for one more; at its bound, `saturated`. */
const roomForRerun = (database: DatabaseSync, head: RerunHead): number => {
  const count = rerunCount(database, head);
  if (count < CHECK_RERUNS_PER_HEAD) return count;
  throw makeNodeRuntimeError(
    "saturated",
    `A head commit takes ${String(CHECK_RERUNS_PER_HEAD)} reruns at most; push a new commit to rerun again.`,
    true,
  );
};

/**
 * Journals a rerun the code host accepted, with its receipt and a
 * `pr.checks.rerun` event on the head's stream: ids alone, never a log. A
 * command id that ran already returns its first result; a head at its bound
 * refuses a new one.
 */
export const recordRerun = (
  database: DatabaseSync,
  { actorId, done, head, now, parameters }: RerunRecord,
): PrChecksRerunConfirmResult => {
  const replayed = replayRerun(database, actorId, parameters);
  if (replayed !== undefined) return replayed;
  const count = roomForRerun(database, head);
  const aggregateId = rerunStreamId(head);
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
        expectedRevision: BigInt(count),
        resultJson: json,
        targetId: aggregateId,
        targetType: PR_CHECK_RERUN_AGGREGATE_TYPE,
      },
      now,
    ),
  );
};
